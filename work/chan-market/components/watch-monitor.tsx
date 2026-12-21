"use client";
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Instrument, Interval, MarketData } from '@/lib/market-types';
import { useLanguage } from '@/lib/language';
import { createWatchMonitor, selectWatchInstruments, selectDerivativeInstruments, type WatchRow, type WatchSnapshot } from '@/lib/watch-monitor';
import { marketDisplayText } from '@/lib/market-i18n';
import { priceText } from './terminal-chart';
import { rankShortTermCandidates, type SignalCandidate } from '@/lib/short-term-candidate-scan';
import { createShortTermSignalNotificationGate } from '@/lib/short-term-signal-notification';
import { restoreQueue, persistQueue, mutateQueueAndPersist, type QueueStorage } from '@/lib/short-term-signal-queue';
import { runShortTermHistoricalReplay, runShortTermHistoricalCostSensitivityReplay, summarizeShortTermReplays, groupShortTermReplays, type ShortTermReplaySummary, type ShortTermReplayGroup, MIN_SHORT_TERM_REPLAY_BARS } from '@/lib/short-term-replay';

export interface WatchMonitorProps {
  watchlist:Instrument[];interval:Interval;enabled?:boolean;onAddInstrument?:(instrument:Instrument)=>void;
  onEnabledChange?:(enabled:boolean)=>void;onSnapshot?:(snapshot:WatchSnapshot)=>void;
  debateSnapshot?:{snapshotId:string;symbol:string;interval:string}|null;
}
function perpetualMarketScore(row:{quoteVolume24h:number;tradeCount24h:number|null;spreadBps:number;bidNotionalUsdt:number;askNotionalUsdt:number}):number|null {
  if(row.tradeCount24h===null)return null;
  const volume=Math.max(0,Math.min(1,Math.log10(Math.max(1,row.quoteVolume24h)/10_000_000)/2));
  const trades=Math.max(0,Math.min(1,Math.log10(Math.max(1,row.tradeCount24h)/500)/2));
  const spread=Math.max(0,Math.min(1,1-Math.max(0,row.spreadBps)/20));
  const depthTotal=Math.max(1,row.bidNotionalUsdt+row.askNotionalUsdt);
  const depthBalance=1-Math.abs(row.bidNotionalUsdt-row.askNotionalUsdt)/depthTotal;
  return Math.round(volume*25+trades*25+spread*25+depthBalance*25);
}
type SignalRejectionEntry = {
  candidate: SignalCandidate;
  httpStatus: number;
  reason: string;
};

type LedgerSignalRow = {
  id:string;symbol:string;interval:string;side:'long'|'short';family:string;score:number;
  generated_at:number;trigger_price:number;invalidation_price:number;target_price:number;
  status:string;entry_price?:number|null;entry_at?:number|null;exit_price?:number|null;
  settled_at?:number|null;result_reason?:string|null;
  evidence?:{
    lifecycle?:Array<{source?:string;candleTime?:number;priceBasis?:string}>;
    debate?:{
      snapshotId:string;status:string;direction:string;consensus:string;approved:boolean;
      independent:Array<{modelId:string;providerModelId:string;role:string;side:string;confidence:number;thesis:string;risks:string[]}>;
      challenges:Array<{modelId:string;targetModelId:string;agrees:boolean;objection:string}>;
      proposal:{side:string;decision:string;rationale:string}|null;
    };
  };
};
type LedgerSignalStats = {
  published:number;triggered:number;wins:number;losses:number;waitingEntry:number;
  pendingSettlement:number;expired:number;untriggered:number;dataGap:number;
  ambiguous:number;triggerRatePct:number|null;winRatePct:number|null;winRateSampleSize:number;
};

function isSignalCandidate(value: unknown): value is SignalCandidate {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  const numericFields = [
    'score', 'coveragePct', 'triggerPrice', 'invalidationPrice',
    'targetPrice', 'riskReward', 'asOf',
  ];
  return typeof v.id === 'string' && v.id.length > 0 &&
    typeof v.symbol === 'string' &&
    typeof v.interval === 'string' &&
    typeof v.family === 'string' &&
    (v.side === 'long' || v.side === 'short') &&
    numericFields.every(key => typeof v[key] === 'number' && Number.isFinite(v[key])) &&
    Array.isArray(v.reasons) && v.reasons.every(x => typeof x === 'string') &&
    Array.isArray(v.warnings) && v.warnings.every(x => typeof x === 'string') &&
    v.status === 'watch' &&
    (v.entryStatus === 'observe' || v.entryStatus === 'waiting' || v.entryStatus === 'ready');
}

function isSignalRejectionEntry(value: unknown): value is SignalRejectionEntry {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return isSignalCandidate(v.candidate) &&
    typeof v.httpStatus === 'number' &&
    Number.isInteger(v.httpStatus) && v.httpStatus >= 400 && v.httpStatus <= 599 &&
    typeof v.reason === 'string' && v.reason.length <= 2000;
}

export default function WatchMonitor({watchlist,interval,enabled:controlledEnabled,onEnabledChange,onSnapshot,onAddInstrument,debateSnapshot}:WatchMonitorProps) {
  const {t,language,locale}=useLanguage();
  const [localEnabled,setLocalEnabled]=useState(false),[rows,setRows]=useState<Record<string,WatchRow>>({}),[candidateRows,setCandidateRows]=useState<Record<string,SignalCandidate[]>>({}),[snapshotRows,setSnapshotRows]=useState<Record<string,WatchSnapshot>>({}),[replayRows,setReplayRows]=useState<Record<string,{summary:ShortTermReplaySummary;groups:ShortTermReplayGroup[];error?:string}>>({});
  const [notificationPermission,setNotificationPermission]=useState<'default'|'granted'|'denied'|'unsupported'>('default');
  const notificationGate=useRef(createShortTermSignalNotificationGate());
  const signalPublishQueue=useRef(new Map<string,SignalCandidate>());
  const signalPublishTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
  const signalPublishBusy=useRef(false);
  const signalRejectionQueue=useRef(new Map<string,{candidate:SignalCandidate;httpStatus:number;reason:string}>());
  const rejectionStorageKey='chan-market:signal-rejection-queue:v1';
  const publishStorageKey='chan-market:signal-publish-queue:v1';
  const [perpetualVenue,setPerpetualVenue]=useState<'binance'|'okx'>('binance');
  const [universeRows,setUniverseRows]=useState<Array<{symbol:string;quoteVolume24h:number;priceChangePct24h:number;tradeCount24h:number|null;spreadBps:number;bidNotionalUsdt:number;askNotionalUsdt:number;rank:number;asOf:number;warnings:string[]}>>([]);
  const [universeLoading,setUniverseLoading]=useState(false),[universeError,setUniverseError]=useState(''),[universeAsOf,setUniverseAsOf]=useState<number|null>(null);
  const [batchReplay,setBatchReplay]=useState<{summary:ShortTermReplaySummary;groups:ShortTermReplayGroup[];symbols:number;insufficientHistory:string[];maxGroupDrawdownR:number|null;scenarios:ReturnType<typeof runShortTermHistoricalCostSensitivityReplay>;errors:string[]}|null>(null);
  const [ledgerSignals,setLedgerSignals]=useState<LedgerSignalRow[]>([]);
  const [ledgerStats,setLedgerStats]=useState<LedgerSignalStats|null>(null);
  const [ledgerAsOf,setLedgerAsOf]=useState<number|null>(null);
  const [ledgerError,setLedgerError]=useState('');
  const enabled=controlledEnabled??localEnabled;
  const callback=useRef(onSnapshot);
  useEffect(()=>{
    let active=true;
    let busy=false;
    const loadLedger=async()=>{
      if(busy)return;
      busy=true;
      try{
        const response=await fetch('/api/short-term-signals?limit=100',{
          credentials:'same-origin',
          headers:{Accept:'application/json'},
          signal:AbortSignal.timeout(10000),
        });
        if(!response.ok)throw new Error(`HTTP ${response.status}`);
        const payload=await response.json() as {asOf?:number;signals?:LedgerSignalRow[];stats?:LedgerSignalStats};
        if(!active)return;
        setLedgerSignals(Array.isArray(payload.signals)?payload.signals:[]);
        setLedgerStats(payload.stats??null);
        setLedgerAsOf(typeof payload.asOf==='number'?payload.asOf:Date.now());
        setLedgerError('');
      }catch(error){
        if(active)setLedgerError(error instanceof Error?error.message:'信号账本读取失败');
      }finally{busy=false;}
    };
    void loadLedger();
    const timer=setInterval(()=>{void loadLedger();},15000);
    return()=>{active=false;clearInterval(timer);};
  },[]);

  function scheduleSignalPublish(delay=350){
    if(signalPublishTimer.current!==null)return;
    signalPublishTimer.current=setTimeout(()=>{
      signalPublishTimer.current=null;
      void flushSignalPublish();
    },delay);
  }

  function persistSignalRejectionQueue():boolean{
    if(typeof window==='undefined')return false;
    try{
      window.localStorage.setItem(rejectionStorageKey,JSON.stringify([...signalRejectionQueue.current.values()]));
      return true;
    }catch(error){
      console.warn('[Signal ledger] 无法保存本地拒绝审计队列：',error);
      return false;
    }
  }
  function persistSignalPublishQueue():boolean{
    if(typeof window==='undefined')return false;
    try{
      window.localStorage.setItem(publishStorageKey,JSON.stringify([...signalPublishQueue.current.values()]));
      return true;
    }catch(error){
      console.warn('[Signal ledger] 无法保存本地信号发布队列：',error);
      return false;
    }
  }
  async function flushSignalRejections(){
    const batch=[...signalRejectionQueue.current.entries()].slice(0,20);
    for(const [id,entry] of batch){
      const response=await fetch('/api/short-term-signal-rejections',{
        method:'POST',
        credentials:'same-origin',
        headers:{'Content-Type':'application/json',Accept:'application/json'},
        body:JSON.stringify({
          signal:entry.candidate,
          httpStatus:entry.httpStatus,
          reason:entry.reason.slice(0,2000),
        }),
        signal:AbortSignal.timeout(12000),
      });
      if(!response.ok){
        const detail=await response.text().catch(()=>'');
        throw new Error(`拒绝信号审计保存失败 HTTP ${response.status}: ${detail}`);
      }
      const result=await response.json() as {saved?:boolean};
      if(result.saved!==true)throw new Error('拒绝信号审计接口未确认保存。');
      if(signalRejectionQueue.current.get(id)===entry){
        signalRejectionQueue.current.delete(id);
        persistSignalRejectionQueue();
      }
    }
  }
  async function submitSignalBatch(batch:SignalCandidate[]):Promise<void>{
    const response=await fetch('/api/short-term-signals',{
      method:'POST',
      credentials:'same-origin',
      headers:{'Content-Type':'application/json',Accept:'application/json'},
      body:JSON.stringify({signals:batch.map(candidate=>
        debateSnapshot&&debateSnapshot.symbol===candidate.symbol&&debateSnapshot.interval===candidate.interval
          ?{...candidate,debateSnapshotId:debateSnapshot.snapshotId}
          :candidate
      )}),
      signal:AbortSignal.timeout(12000),
    });
    if(!response.ok){
      const detail=await response.text().catch(()=>'');
      if(response.status>=400&&response.status<500&&response.status!==408&&response.status!==429){
        if(batch.length>1){
          const middle=Math.ceil(batch.length/2);
          await submitSignalBatch(batch.slice(0,middle));
          await submitSignalBatch(batch.slice(middle));
          return;
        }
        const candidate=batch[0];
        signalRejectionQueue.current.set(candidate.id,{
          candidate,
          httpStatus:response.status,
          reason:(detail||'服务端拒绝该信号，未返回详细原因。').slice(0,2000),
        });
        if(!persistSignalRejectionQueue())
          throw new Error('拒绝审计队列未能持久化，保留原信号并稍后重试。');
        if(signalPublishQueue.current.get(candidate.id)===candidate){
          signalPublishQueue.current.delete(candidate.id);
          persistSignalPublishQueue();
        }
          console.error('[Signal ledger] 单条信号已转入拒绝审计队列：',candidate.id,response.status,detail);
        return;
      }
      throw new Error(`Signal ledger HTTP ${response.status}: ${detail}`);
    }
    const result=await response.json() as {accepted?:number};
    if(result.accepted!==batch.length)
      throw new Error('Signal ledger 返回数量与提交数量不一致。');
    for(const candidate of batch){
      if(signalPublishQueue.current.get(candidate.id)===candidate)
        signalPublishQueue.current.delete(candidate.id);
    }
    persistSignalPublishQueue();
  }
  async function flushSignalPublish(){
    if(signalPublishBusy.current)return;
    const batch=[...signalPublishQueue.current.values()].slice(0,100);
    if(!batch.length&&!signalRejectionQueue.current.size)return;
    signalPublishBusy.current=true;
    try{
      if(batch.length)await submitSignalBatch(batch);
      await flushSignalRejections();
      if(signalPublishQueue.current.size||signalRejectionQueue.current.size)
        scheduleSignalPublish(100);
    }catch(error){
      const message=error instanceof Error?error.message:'未知审计或账本错误';
      if(signalRejectionQueue.current.size)console.warn('[Signal ledger] 拒绝审计待重试：',message);
      console.warn('[Signal ledger] 提交或拒绝审计暂时失败，保留队列并稍后重试：',error);
      scheduleSignalPublish(5000);
    }finally{
      signalPublishBusy.current=false;
    }
  }
  useEffect(()=>{
    if(typeof window==='undefined')return;
    setNotificationPermission('Notification' in window?Notification.permission:'unsupported');

    // 拒绝审计队列独立恢复，损坏时不影响普通发布队列。
    try{
      const raw=window.localStorage.getItem(rejectionStorageKey);
      if(raw){
        const entries=JSON.parse(raw) as Array<{candidate:SignalCandidate;httpStatus:number;reason:string}>;
        if(Array.isArray(entries)){
          for(const entry of entries){
            if(entry?.candidate&&typeof entry.candidate.id==='string'&&
              Number.isInteger(entry.httpStatus)&&typeof entry.reason==='string'){
              signalRejectionQueue.current.set(entry.candidate.id,entry);
            }
          }
        }
      }
    }catch(error){
      console.warn('[Signal ledger] 拒绝审计队列恢复失败：',error);
    }

    // 普通信号队列独立恢复，损坏时不影响拒绝审计队列。
    try{
      const publishRaw=window.localStorage.getItem(publishStorageKey);
      if(publishRaw){
        const entries=JSON.parse(publishRaw) as SignalCandidate[];
        if(Array.isArray(entries)){
          for(const entry of entries){
            if(entry&&typeof entry.id==='string'&&entry.status==='watch')
              signalPublishQueue.current.set(entry.id,entry);
          }
        }
      }
    }catch(error){
      console.warn('[Signal ledger] 信号发布队列恢复失败：',error);
    }

    if(signalRejectionQueue.current.size||signalPublishQueue.current.size)
      scheduleSignalPublish(0);
  },[]);
  async function enableSignalNotifications(){
    if(typeof window==='undefined'||!('Notification' in window)){setNotificationPermission('unsupported');return;}
    try{setNotificationPermission(await Notification.requestPermission());}catch{setNotificationPermission('denied');}
  }
  useEffect(()=>{callback.current=onSnapshot;},[onSnapshot]);
  useEffect(()=>{
    let active=true;
    let inFlight=false;
    setUniverseRows([]);
    setUniverseAsOf(0);
    setUniverseError('');
    const scan=async()=>{
      if(!active||inFlight)return;
      inFlight=true;
      setUniverseLoading(true);
      setUniverseError('');
      try{
        const response=await fetch(`/api/perpetual-universe?venue=${perpetualVenue}&limit=100&minQuoteVolume24h=10000000&minTrades24h=500&maxAbsPriceChangePct24h=50`,{method:'GET',credentials:'same-origin',headers:{Accept:'application/json'},signal:AbortSignal.timeout(12000)});
        const payload=await response.json() as {candidates?:typeof universeRows;asOf?:number;error?:string};
        if(!response.ok||!Array.isArray(payload.candidates))throw new Error(payload.error||'合约扫描暂不可用，请检查本机行情服务。');
        if(active){setUniverseRows(payload.candidates);setUniverseAsOf(payload.asOf??Date.now());}
      }catch(error){
        if(active){
          const message=error instanceof Error?error.message:'合约扫描失败。';
          setUniverseError(perpetualVenue==='binance'&&message.includes('HTTP 451')
            ?t('Binance 上游返回 HTTP 451：当前网络或地区无法访问该行情接口。可以切换 OKX USDT-SWAP；系统不会绕过访问限制。','Binance upstream returned HTTP 451: this market-data endpoint is unavailable from the current network or region. You can switch to OKX USDT-SWAP; the system will not bypass access restrictions.')
            :message);
        }
      }finally{
        inFlight=false;
        if(active)setUniverseLoading(false);
      }
    };
    void scan();
    const timer=window.setInterval(()=>{void scan();},300000);
    return ()=>{active=false;window.clearInterval(timer);};
  },[perpetualVenue]);

  const instruments=useMemo(()=>selectWatchInstruments(watchlist),[watchlist]);
  const derivativeInstruments=useMemo(()=>selectDerivativeInstruments(instruments),[instruments]);
  const derivativeKeys=useMemo(()=>new Set(derivativeInstruments.map(instrument=>instrument.market+':'+instrument.symbol)),[derivativeInstruments]);
  useEffect(()=>{
    if(!enabled||perpetualVenue!=='okx')return;
    const symbols=derivativeInstruments
      .filter(instrument=>instrument.market==='crypto'&&/^[A-Z0-9]{2,26}USDT$/.test(instrument.symbol))
      .slice(0,20).map(instrument=>instrument.symbol);
    if(!symbols.length)return;
    void fetch('/api/okx-trade-prewarm',{
      method:'POST',credentials:'same-origin',
      headers:{'Content-Type':'application/json',Accept:'application/json'},
      body:JSON.stringify({symbols}),signal:AbortSignal.timeout(12000)
    }).catch(()=>{});
  },[enabled,perpetualVenue,derivativeInstruments]);

  useEffect(()=>{
    if(!enabled){
      setCandidateRows({});
      setSnapshotRows({});
      if(signalPublishTimer.current!==null){
        clearTimeout(signalPublishTimer.current);
        signalPublishTimer.current=null;
      }
      if(signalPublishQueue.current.size||signalRejectionQueue.current.size)scheduleSignalPublish(0);
      return;
    }
    setCandidateRows({});setSnapshotRows({});setReplayRows({});setBatchReplay(null);notificationGate.current.resetBaselines();
    const monitors:ReturnType<typeof createWatchMonitor>[]=[];
    const startMonitor=(scanInterval:Interval,primary=false)=>{
      const monitor=createWatchMonitor({watchlist:instruments,interval:scanInterval,perpetualVenue,
        onSnapshot:snapshot=>{
          if(primary){
            callback.current?.(snapshot);
            const key=`${snapshot.data.instrument.market}:${snapshot.data.instrument.symbol}`;
            setSnapshotRows(previous=>({...previous,[key]:snapshot}));
          }
          if(snapshot.candidates?.length){
            for(const candidate of snapshot.candidates){
              if(candidate.status==='watch')
                signalPublishQueue.current.set(candidate.id,candidate);
            }
            persistSignalPublishQueue();
            scheduleSignalPublish();
          }
          const key=`${snapshot.data.instrument.market}:${snapshot.data.instrument.symbol}:${scanInterval}`;
          const newSignals=snapshot.candidates===undefined?[]:notificationGate.current.observe(key,snapshot.candidates,Date.now());
          if(typeof window!=='undefined'&&'Notification' in window&&Notification.permission==='granted'){
            for(const candidate of newSignals){
              const title=`${candidate.symbol} ${candidate.interval} ${candidate.side==='long'?'偏多':'偏空'}新信号`;
              const body=`${familyLabel(candidate.family)} · 评分 ${candidate.score}/100 · R:R 1:${candidate.riskReward.toFixed(2)} · 目标 ${priceText(candidate.targetPrice)} · ${candidate.side==='long'?'上方压力':'下方支撑'} ${candidate.side==='long'?(candidate.nearestResistance?priceText(candidate.nearestResistance.low):'未识别'):(candidate.nearestSupport?priceText(candidate.nearestSupport.high):'未识别')}`;
              try{
                const notice=new Notification(title,{body,tag:`short-term-signal:${candidate.id}`});
                notice.onclick=()=>{window.focus();document.getElementById('short-term-candidates')?.scrollIntoView({behavior:'smooth',block:'start'});notice.close();};
              }catch{setNotificationPermission('unsupported');}
            }
          }
          setCandidateRows(previous=>({...previous,[key]:snapshot.candidates??[]}));
        },
        ...(primary?{onStatus:(row:WatchRow)=>setRows(previous=>{const next:Record<string,WatchRow>={};for(const i of instruments){const key=`${i.market}:${i.symbol}`;if(previous[key])next[key]=previous[key];}next[`${row.instrument.market}:${row.instrument.symbol}`]=row;return next;})}:{}),
      });
      monitor.start();monitors.push(monitor);
    };
    startMonitor(interval,true);
    for(const scanInterval of ['5m','15m'] as const)if(scanInterval!==interval)startMonitor(scanInterval);
    if(signalPublishQueue.current.size||signalRejectionQueue.current.size)scheduleSignalPublish(0);
    return()=>{
      for(const monitor of monitors)monitor.stop();
      if(signalPublishTimer.current!==null){
        clearTimeout(signalPublishTimer.current);
        signalPublishTimer.current=null;
      }
    };
  },[enabled,instruments,interval,perpetualVenue]);
  const candidates=rankShortTermCandidates(instruments.flatMap(instrument=>['5m','15m'].flatMap(scanInterval=>candidateRows[`${instrument.market}:${instrument.symbol}:${scanInterval}`]??[])),Date.now())
    .filter(candidate=>candidate.status==='watch')
    .map(candidate=>({instrument:instruments.find(item=>item.market==='crypto'&&item.symbol===candidate.symbol)!,candidate}));
  const familyLabel=(family:SignalCandidate['family'])=>family==='momentum-burst'?t('动能脉冲','Momentum burst'):family==='trend-pullback'?t('趋势回踩','Trend pullback'):t('突破回踩','Breakout retest');
  function runReplay(instrument:Instrument){
    const key=`${instrument.market}:${instrument.symbol}`,snapshot=snapshotRows[key];
    if(!snapshot)return;
    try{
      // Bound the on-device calculation to the latest 250 completed candles.
      // Candidate discovery remains causal; the full captured suffix is used for its forward window.
      const data={...snapshot.data,candles:snapshot.data.candles.filter(bar=>bar.closed===true).slice(-250)};
      const outcomes=runShortTermHistoricalReplay(data);
      setReplayRows(previous=>({...previous,[key]:{summary:summarizeShortTermReplays(outcomes),groups:groupShortTermReplays(outcomes)}}));
    }catch(error){
      setReplayRows(previous=>({...previous,[key]:{summary:summarizeShortTermReplays([]),groups:[],error:error instanceof Error?error.message:'Replay failed'}}));
    }
  }
  function runBatchReplay(){
    const eligible=instruments.filter(instrument=>instrument.market==='crypto'&&instrument.symbol.endsWith('USDT')&&snapshotRows[`${instrument.market}:${instrument.symbol}`]);
    const datasets:MarketData[]=[];
    const errors:string[]=[],insufficientHistory:string[]=[];
    let replayedSymbols=0;
    for(const instrument of eligible){
      const key=`${instrument.market}:${instrument.symbol}`,snapshot=snapshotRows[key];
      if(!snapshot)continue;
      try{
        const closedCandles=snapshot.data.candles.filter(bar=>bar.closed===true).slice(-250);
        if(closedCandles.length<MIN_SHORT_TERM_REPLAY_BARS){insufficientHistory.push(instrument.symbol);continue;}
        datasets.push({...snapshot.data,candles:closedCandles});
        replayedSymbols++;
      }catch(error){errors.push(`${instrument.symbol}: ${error instanceof Error?error.message:'Replay failed'}`);}
    }
    try{
      const scenarios=runShortTermHistoricalCostSensitivityReplay(datasets);
      const base=scenarios.find(scenario=>scenario.id==='base')??scenarios[0];
      const groups=base?.groups??[];
      const maxGroupDrawdownR=groups.length?Math.max(...groups.map(group=>group.maxDrawdownR)):null;
      setBatchReplay({summary:base?.summary??summarizeShortTermReplays([]),groups,symbols:replayedSymbols,insufficientHistory,maxGroupDrawdownR,scenarios,errors});
    }catch(error){
      setBatchReplay({summary:summarizeShortTermReplays([]),groups:[],symbols:replayedSymbols,insufficientHistory,maxGroupDrawdownR:null,scenarios:[],errors:[...errors,error instanceof Error?error.message:'Cost sensitivity replay failed']});
    }
  }
  function addUniverseCandidate(symbol:string){
    const instrument:Instrument={id:'crypto:'+symbol,symbol,name:symbol.replace(/USDT$/,' / USDT'),market:'crypto',exchange:perpetualVenue==='okx'?'OKX USDT-SWAP':'Binance USDⓈ-M',currency:'USDT'};
    onAddInstrument?.(instrument);
  }
  function toggle(){const next=!enabled;if(controlledEnabled===undefined)setLocalEnabled(next);onEnabledChange?.(next);}
  return <section className="watch-monitor panel" aria-label={t('自选监测','Watchlist monitoring')}>
      <header className="watch-monitor-heading"><div><h2>{t('自选监测','Watchlist monitor')}</h2><p>{enabled?t('开窗运行 · 每轮至少间隔60秒','While this window is open · at least 60s between rounds'):t('已关闭 · 不占用监测请求','Off · no monitoring requests')}</p></div><div className="watch-monitor-heading-actions"><button type="button" onClick={()=>void enableSignalNotifications()} disabled={notificationPermission!=='default'}>{notificationPermission==='granted'?t('信号通知已开启','Notifications enabled'):notificationPermission==='denied'?t('浏览器已禁止通知','Notifications blocked'):notificationPermission==='unsupported'?t('设备不支持通知','Notifications unavailable'):t('开启新信号通知','Enable signal alerts')}</button><button className={`watch-monitor-toggle ${enabled?'active':''}`} aria-pressed={enabled} disabled={!instruments.length} onClick={toggle}>{enabled?t('停止监测','Stop monitoring'):t('开启监测','Start monitoring')}</button></div></header>
    <p className="watch-monitor-note">{t(`信号自动扫描5分钟与15分钟，不受图表周期影响；行情状态按当前图表周期显示。仅对监测启动后的新鲜有效候选发送浏览器通知；需手动开启通知并保持页面打开。监测前 ${instruments.length} 个自选（最多100个），前20个USDT合约币种增强合约数据。`,`Signals are scanned automatically on 5m and 15m, independent of the chart interval. Feed status follows the chart interval. Browser alerts are only for new fresh, qualified candidates after startup; enable alerts manually and keep this page open. Monitoring the first ${instruments.length} saved symbols (maximum 100); the first 20 USDT perpetuals receive derivatives enrichment.`)}</p>
    <div className="watch-monitor-overview" aria-label={t('监测概览','Monitoring overview')}>
      <article><span>{t('监测标的','监测标的')}</span><strong>{instruments.length}<small> / 100</small></strong><em>{t('自选币种与资产','Saved instruments')}</em></article>
      <article><span>{t('合约增强','合约增强')}</span><strong>{derivativeInstruments.length}<small> / 20</small></strong><em>{t('优先合约数据通道','Priority enrichment')}</em></article>
      <article><span>{t('短线候选','短线候选')}</span><strong>{candidates.length}</strong><em>{t('5分与15分通过筛选','Qualified on 5m and 15m')}</em></article>
      <article className={enabled?'monitor-live':'monitor-idle'}><span>{t('监测引擎','监测引擎')}</span><strong>{enabled?t('运行中','LIVE'):t('已暂停','PAUSED')}</strong><em>{enabled?t('窗口开启时轮询','Polling while open'):t('未发送监测请求','No polling requests')}</em></article>
    </div>
    <label className="watch-monitor-note">{t('合约数据源','Perpetual data source')} <select value={perpetualVenue} onChange={event=>setPerpetualVenue(event.target.value as 'binance'|'okx')}><option value="binance">Binance USDⓈ-M</option><option value="okx">OKX USDT-SWAP</option></select> <span>{perpetualVenue==='okx'?t('OKX使用历史主动成交量与OI；严格时间匹配失败时会降低证据覆盖度。','OKX uses historical taker flow; OI timestamp semantics remain unverified and are excluded from scoring until validated.'):t('Binance USDⓈ-M合约证据。','Binance USDⓈ-M derivatives evidence.')}</span></label>
    {!instruments.length?<p className="empty-watch">{t('先把标的加入自选，再开启监测。','Add instruments to the watchlist before starting.')}</p>:<div className="watch-monitor-table-wrap"><table className="watch-monitor-table"><thead><tr><th>{t('标的','Symbol')}</th><th>{t('行情状态','Feed state')}</th><th>{t('最近K线价格','Latest bar price')}</th><th>{t('最近检查','Last check')}</th><th>{t('K线年龄','Bar age')}</th><th>{t('短线评分','Short-term score')}</th></tr></thead><tbody>{instruments.map(instrument=>{
      const candidate=rows[`${instrument.market}:${instrument.symbol}`],row=candidate?.interval===interval?candidate:undefined;
      const state=!enabled?t('已停止','Stopped'):row?.state==='loading'?t('获取中','Fetching'):row?.state==='waiting'||!row?t('排队中','Queued'):row.health?(language==='zh'?row.health.label:row.health.labelEn):t('等待数据','Waiting');
      return <tr key={instrument.id}><td><b>{instrument.symbol}</b><small>{instrument.name}</small></td><td className={`feed-${row?.health?.state||'unknown'}`} title={row?.health?marketDisplayText(t(row.health.detail,row.health.detailEn),language):''}>{state}</td><td title={row?.source ? marketDisplayText(row.source,language) : undefined}>{row?.price!=null?priceText(row.price):'—'}</td><td>{row?.checkedAtMs?new Date(row.checkedAtMs).toLocaleTimeString(locale,{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}):'—'}</td><td>{row?.health?.ageMs!=null?(row.health.ageMs>=60000?`${Math.floor(row.health.ageMs/60000)}m ${Math.floor(row.health.ageMs%60000/1000)}s`:`${Math.floor(row.health.ageMs/1000)}s`):'—'}</td><td>{(()=>{const scores=candidates.filter(item=>item.candidate.symbol===instrument.symbol).map(item=>item.candidate.score);return scores.length?`${Math.max(...scores)}/100`:'—';})()}</td></tr>;
    })}</tbody></table></div>}
    <section className="watch-candidates perpetual-universe" aria-label={t('自动合约候选池','Automatic perpetual candidates')}>
      <header><h3>{t('USDT永续合约扫描池','USDT perpetual scan pool')}</h3><span>{t('只读行情 · 不自动加入自选','Read-only market data · never auto-adds to watchlist')}</span></header>
      <div className="perpetual-universe-toolbar"><small>{universeLoading?t('自动扫描中…','Auto scanning…'):t('每5分钟自动刷新','Auto-refresh every 5 minutes')}</small>{universeAsOf!==null&&universeAsOf>0&&<small>{t('更新时间','Updated')} {new Date(universeAsOf).toLocaleTimeString(locale,{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})}</small>}</div>
      {universeError&&<p role="alert">{universeError}</p>}
      {!universeRows.length&&!universeLoading&&!universeError&&<p>{perpetualVenue==='okx'?t('自动扫描按24小时USDT成交额、价格变化和盘口价差筛选OKX线性永续合约；成交笔数不参与筛选。','Automatically scan OKX linear swaps by 24h USDT turnover, price change and spread; trade count is unavailable and not used.'):t('自动扫描按成交额、成交笔数和盘口价差筛选USDT永续合约。','Automatically scan USDT perpetuals by 24h volume, trade count and best bid/ask spread.')}</p>}
      {!!universeRows.length&&<div className="watch-candidate-list">{universeRows.map(row=>{
        const already=watchlist.some(item=>item.market==='crypto'&&item.symbol===row.symbol);
        return <article className="watch-candidate" key={row.symbol}>
          <div className="watch-candidate-top"><strong>#{row.rank} {row.symbol}</strong><span>{t('24h成交额','24h volume')} {new Intl.NumberFormat(locale,{notation:'compact',maximumFractionDigits:2}).format(row.quoteVolume24h)} USDT</span><span>{row.priceChangePct24h>=0?'+':''}{row.priceChangePct24h.toFixed(2)}%</span></div>
          <div className="watch-candidate-metrics"><span>{t('成交笔数','Trades')} {row.tradeCount24h===null?'N/A':new Intl.NumberFormat(locale).format(row.tradeCount24h)}</span><span>{t('盘口价差','Spread')} {row.spreadBps.toFixed(1)} bps</span><span>{t('买一名义额','Top bid')} {new Intl.NumberFormat(locale,{notation:'compact',maximumFractionDigits:2}).format(row.bidNotionalUsdt)} USDT</span><span>{t('卖一名义额','Top ask')} {new Intl.NumberFormat(locale,{notation:'compact',maximumFractionDigits:2}).format(row.askNotionalUsdt)} USDT</span><span>{already?t('已在自选','In watchlist'):t('候选','Candidate')}</span><span>{t('市场活跃度评分','Market activity score')} <b>{perpetualMarketScore(row)===null?'N/A':perpetualMarketScore(row)+'/100'}</b></span></div>
          <button type="button" className="perpetual-universe-add" disabled={already||!onAddInstrument} onClick={()=>addUniverseCandidate(row.symbol)}>{already?t('已添加','Added'):t('加入自选','Add to watchlist')}</button>
        </article>;
      })}</div>}
    </section>
    {(interval==='5m'||interval==='15m')&&<section className="watch-candidates" aria-label={t('合约数据质量','Derivatives data quality')}>
      <header><h3>{t('合约数据质量','Derivatives data quality')}</h3><span>{t(`合约增强 ${derivativeInstruments.length} 个；其余仅扫描K线` ,`Derivatives enrichment: ${derivativeInstruments.length}; remaining symbols use candle-only scans`)}</span></header>
      {!enabled?<p>{t('开启监测后显示合约数据质量。','Enable monitoring to inspect derivatives data quality.')}</p>:<div className="watch-candidate-list">{instruments.filter(instrument=>instrument.market==='crypto'&&instrument.symbol.endsWith('USDT')).map(instrument=>{
        const metrics=snapshotRows[`crypto:${instrument.symbol}`]?.perpetual;
        const knownOi=metrics?.openInterest.filter(sample=>sample.timestampBasis!=='unknown').length??0;
        const unknownOi=metrics?.openInterest.filter(sample=>sample.timestampBasis==='unknown').length??0;
        return <article className="watch-candidate" key={instrument.id}>
          <div className="watch-candidate-top"><strong>{instrument.symbol}</strong><span>{t('数据状态','Feed')} {metrics?.status??(derivativeKeys.has('crypto:'+instrument.symbol)?t('尚无数据','No data'):t('未进入合约增强前20','Outside derivatives top 20'))}</span><span>{metrics?.venue??'—'}</span></div>
          <div className="watch-candidate-metrics">
            <span>{t('主动成交样本','Taker-flow rows')} {metrics?.flow.length??0}</span>
            <span>OI {t('已验证','verified')} {knownOi}</span>
            <span>OI {t('时间语义未知','timestamp unknown')} {unknownOi}</span>
            <span>{t('最近结算费率','Settled funding')} {metrics?.fundingRate===null||metrics?.fundingRate===undefined?'—':(metrics.fundingRate*100).toFixed(4)+'%'}</span>
          </div>
          {metrics?.warnings.length?<small>{metrics.warnings.slice(0,2).join(' ')}</small>:<small>{t('暂无数据质量警告','No data-quality warnings reported')}</small>}
        </article>;
      })}</div>}
    </section>}
    <section id="short-term-candidates" className="watch-candidates watch-candidates-disclosure" aria-label={t('短线候选信号','Short-term signal candidates')}>
      <header><h3>{t('短线候选信号','Short-term candidates')}</h3><span>{t('评分按可用证据归一到100；覆盖度单独显示，不代表胜率','Evidence score is not win probability')}</span></header>
      {!enabled?<p>{t('开启自选监测后生成候选信号。','Enable watchlist monitoring to generate candidates.')}</p>:!candidates.length?<p>{t('当前5分钟与15分钟周期没有通过筛选的候选信号，或高周期数据尚不足。','No qualifying 5m or 15m candidates yet, or higher-timeframe history is insufficient.')}</p>:<div className="watch-candidate-list">{candidates.map(({instrument,candidate},index)=><article className={`watch-candidate ${candidate.status}`} key={candidate.id}>
        <div className="watch-candidate-top"><strong>#{index+1} {instrument.symbol}</strong><span>{t('周期','Timeframe')} {candidate.interval}</span><span>{familyLabel(candidate.family)}</span><span className={candidate.side==='long'?'long':'short'}>{candidate.side==='long'?t('偏多','Long'):t('偏空','Short')}</span><span>{candidate.freshness==='stale'?t('过期候选','Stale candidate'):candidate.status==='filtered'?t('已过滤','Filtered'):candidate.entryStatus==='ready'?t('条件齐备 · 等待触发','Conditions met · awaiting trigger'):candidate.entryStatus==='waiting'?t('等待确认','Awaiting confirmation'):t('观察机会','Watch opportunity')}</span></div>
        <div className="watch-candidate-metrics">{candidate.derivativeVenue&&<span>{candidate.derivativeVenue}</span>}<span>{t('短线评分','Signal score')} {candidate.score} / 100 · {t('证据覆盖','Coverage')} {candidate.coveragePct}%</span><span>{t('优先级指数','Priority index')} {candidate.priorityScore}/100 · {candidate.freshness==='fresh'?t('新鲜','Fresh'):t('过期','Stale')}</span><span>{t('风险回报','R:R')} 1:{candidate.riskReward.toFixed(2)}</span><span>{t('触发参考','Trigger')} {priceText(candidate.triggerPrice)}</span><span>{t('失效参考','Invalidation')} {priceText(candidate.invalidationPrice)}</span><span>{t('目标参考','Target')} {priceText(candidate.targetPrice)}</span>{candidate.takerImbalance!==undefined&&candidate.takerImbalance!==null&&<span>{t('主动买卖差','Taker imbalance')} {(candidate.takerImbalance*100).toFixed(1)}%</span>}{candidate.oiChangePct!==undefined&&candidate.oiChangePct!==null&&<span>OI {candidate.oiChangePct.toFixed(2)}%</span>}{candidate.fundingRate!==undefined&&candidate.fundingRate!==null&&<span>{t('最近结算费率','Last settled funding')} {(candidate.fundingRate*100).toFixed(3)}%</span>}{candidate.nearestSupport&&<span>{t('最近支撑区','Nearest support')} {priceText(candidate.nearestSupport.low)} – {priceText(candidate.nearestSupport.high)} · {candidate.nearestSupport.touches}{t('次触碰',' touches')} · {candidate.nearestSupport.timeframe}</span>}{candidate.nearestResistance&&<span>{t('最近压力区','Nearest resistance')} {priceText(candidate.nearestResistance.low)} – {priceText(candidate.nearestResistance.high)} · {candidate.nearestResistance.touches}{t('次触碰',' touches')} · {candidate.nearestResistance.timeframe}</span>}{candidate.roomToOpposingZoneR!==undefined&&candidate.roomToOpposingZoneR!==null&&<span>{t('到前方关键区域','Room to opposing zone')} {candidate.roomToOpposingZoneR.toFixed(2)}R</span>}</div>
        <p>{candidate.reasons.join(' ')}</p>{candidate.warnings.length>0&&<small>{candidate.warnings.join(' ')}</small>}
      </article>)}</div>}
    </section>

    <section className="watch-signal-ledger" aria-label={t('短线信号记录','Short-term signal ledger')}>
      <header><h3>{t('短线信号记录','Short-term signal ledger')}</h3><span>{t('已发布信号 · 每15秒刷新 · 模拟行情触价统计','Published signals · refreshes every 15s · simulated candle-touch accounting')}</span></header>
      {ledgerError&&<small role="status">{t('信号账本暂时无法读取','Signal ledger temporarily unavailable')}: {ledgerError}</small>}
      {ledgerStats&&<div className="watch-signal-ledger-stats">
        <span>{t('已发布','Published')} <b>{ledgerStats.published}</b></span>
        <span>{t('已触发','Triggered')} <b>{ledgerStats.triggered}</b></span>
        <span>{t('胜率','Win rate')} <b>{ledgerStats.winRatePct===null?'—':`${ledgerStats.winRatePct.toFixed(1)}%`}</b> <small>n={ledgerStats.winRateSampleSize}</small></span>
        <span>{t('等待入场','Waiting')} <b>{ledgerStats.waitingEntry}</b></span>
        <span>{t('待结算','Open')} <b>{ledgerStats.pendingSettlement}</b></span>
        <span>{t('模糊','Ambiguous')} <b>{ledgerStats.ambiguous}</b></span>
        <span>{t('数据缺口','Data gaps')} <b>{ledgerStats.dataGap}</b></span>
        <span>{t('未触发/过期','Untriggered/expired')} <b>{ledgerStats.untriggered+ledgerStats.expired}</b></span>
      </div>}
      {!ledgerSignals.length?<p>{t('暂无已发布信号记录。过滤候选不会进入此表。','No published signal records yet. Filtered candidates are excluded.')}</p>:<div className="watch-signal-ledger-list">
        {ledgerSignals.map(signal=>{
          const statusLabel:Record<string,string>={
            waiting_entry:t('等待入场','Waiting entry'),entered:t('已模拟入场','Simulated entry'),
            won:t('止盈','Target hit'),lost:t('止损','Stop hit'),ambiguous:t('结果模糊','Ambiguous'),
            data_gap:t('行情缺口','Data gap'),expired:t('已过期','Expired'),untriggered:t('未触发','Untriggered'),
          };
          const latestEvidence=signal.evidence?.lifecycle?.at(-1);
          return <article className="watch-signal-ledger-item" key={signal.id}>
            <div className="watch-signal-ledger-heading">
              <strong>{signal.symbol}</strong><span>{signal.interval}</span>
              <span className={signal.side==='long'?'long':'short'}>{signal.side==='long'?t('看多','Long'):t('看空','Short')}</span>
              <b>{statusLabel[signal.status]??signal.status}</b>
            </div>
            <div className="watch-signal-ledger-prices">
              <span>{t('触发','Trigger')} {priceText(signal.trigger_price)}</span>
              <span>{t('止损','Stop')} {priceText(signal.invalidation_price)}</span>
              <span>{t('目标','Target')} {priceText(signal.target_price)}</span>
              {signal.entry_price!=null&&<span>{t('模拟入场','Entry')} {priceText(signal.entry_price)}</span>}
              {signal.exit_price!=null&&<span>{t('模拟退出','Exit')} {priceText(signal.exit_price)}</span>}
            </div>
            <small>{new Date(signal.generated_at).toLocaleString(locale)} · {signal.family} · {t('评分','Score')} {signal.score}</small>
            {signal.result_reason&&<small>{signal.result_reason}</small>}
            {signal.evidence?.debate&&<details className="watch-signal-debate">
              <summary>{t('关联三模型辩论','Linked three-model debate')} · {signal.evidence.debate.consensus} · {signal.evidence.debate.approved?t('通过','Approved'):t('未通过','Not approved')}</summary>
              <small>Snapshot: {signal.evidence.debate.snapshotId}</small>
              {signal.evidence.debate.independent.map(report=><p key={report.providerModelId}>
                <b>{report.providerModelId||report.modelId}</b> · {report.side} · {Math.round(report.confidence*100)}% · {report.thesis}
                {report.risks.length>0&&<small> · {t('风险','Risks')}: {report.risks.join('；')}</small>}
              </p>)}
              {signal.evidence.debate.challenges.map((challenge,index)=><p key={`challenge-${index}`}>
                <b>{challenge.modelId} → {challenge.targetModelId}</b> · {challenge.agrees?t('认可','Agrees'):t('反对','Objects')} · {challenge.objection}
              </p>)}
              {signal.evidence.debate.proposal&&<p><b>{t('中央裁决','Adjudication')} · {signal.evidence.debate.proposal.side} / {signal.evidence.debate.proposal.decision}</b> · {signal.evidence.debate.proposal.rationale}</p>}
            </details>}
            {latestEvidence&&<small>{t('行情证据','Candle evidence')}: {latestEvidence.source??'—'} · {latestEvidence.candleTime?new Date(latestEvidence.candleTime*1000).toLocaleString(locale):'—'}</small>}
          </article>;
        })}
      </div>}
      {ledgerAsOf&&<small>{t('账本更新时间','Ledger updated')}: {new Date(ledgerAsOf).toLocaleTimeString(locale)}</small>}
      <small>{t('胜率只计算已结算的止盈与止损；模糊、数据缺口、未触发和待结算记录不计入分母。OHLC触价不代表真实成交。','Win rate includes only settled target/stop outcomes; ambiguous, data-gap, untriggered and pending records are excluded. OHLC touches are not real fills.')}</small>
    </section>

    {(interval==='5m'||interval==='15m')&&<section className="watch-replay" aria-label={t('历史策略回放','Historical strategy replay')}>
      <header><h3>{t('历史策略回放','Historical strategy replay')}</h3><span>{t('最近250根已收盘K线 · 仅模拟研究','Latest 250 completed candles · research only')}</span></header>
      <p>{t('逐根重建历史候选，再观察后续12根K线。历史主动成交流、OI未回填，不会伪造这些证据。','Rebuilds candidates candle by candle and evaluates the next 12 bars. Historical taker flow and OI are not backfilled or fabricated.')}</p>
      <div className="watch-replay-batch">
        <button type="button" disabled={!enabled||!instruments.some(instrument=>instrument.market==='crypto'&&instrument.symbol.endsWith('USDT')&&snapshotRows[`${instrument.market}:${instrument.symbol}`])} onClick={runBatchReplay}>{t('运行全部可用币种','Run all available symbols')}</button>
        {batchReplay&&<div className="watch-replay-result">
          <small>{t(`批量回放 ${batchReplay.symbols} 个币种`,`Batch replay across ${batchReplay.symbols} symbols`)}</small>
          <span>{t('完整样本','Completed')} <b>{batchReplay.summary.completed}</b></span>
          <span>{t('胜率','Win rate')} <b>{batchReplay.summary.winRatePct===null?'—':`${batchReplay.summary.winRatePct.toFixed(1)}%`}</b></span>
          <span>{t('平均净R','Avg net R')} <b>{batchReplay.summary.averageNetR===null?'—':batchReplay.summary.averageNetR.toFixed(2)}</b></span>
          <span>{t('盈亏因子','Profit factor')} <b>{batchReplay.summary.profitFactor===null?'—':batchReplay.summary.profitFactor.toFixed(2)}</b></span>
          <span>{t('最高分组回撤R','Highest group drawdown R')} <b>{batchReplay.maxGroupDrawdownR===null?'—':batchReplay.maxGroupDrawdownR.toFixed(2)}</b></span>
          {batchReplay.scenarios.map(scenario=><small key={scenario.id}>{scenario.label} · {t('每边手续费','fee/side')} {scenario.costs.feeBps} bps · {t('每边滑点','slippage/side')} {scenario.costs.slippageBps} bps · {t('完整样本','completed')} {scenario.summary.completed} · {t('胜率','win rate')} {scenario.summary.winRatePct===null?'—':`${scenario.summary.winRatePct.toFixed(1)}%`} · {t('平均净R','avg net R')} {scenario.summary.averageNetR===null?'—':scenario.summary.averageNetR.toFixed(2)} · {t('盈亏因子','PF')} {scenario.summary.profitFactor===null?'—':scenario.summary.profitFactor.toFixed(2)}</small>)}
          {batchReplay.groups.map(group=><small key={`${group.family}:${group.symbol}:${group.interval}`}>{group.symbol} · {group.family} · {group.completed} {t('笔','trades')} · {group.eligibleForRanking?t(`排名 ${group.rank}`,`Rank ${group.rank}`):t('样本不足30笔','Fewer than 30 trades')}</small>)}
          {batchReplay.insufficientHistory.length>0&&<small>{t(`历史不足${MIN_SHORT_TERM_REPLAY_BARS}根K线，未回放：`,`Fewer than ${MIN_SHORT_TERM_REPLAY_BARS} completed candles; skipped: `)}{batchReplay.insufficientHistory.join(', ')}</small>}{batchReplay.errors.map(error=><small key={error}>{error}</small>)}
          <small>{t('汇总数据仅代表当前捕获窗口，不能替代跨行情阶段的独立验证。','Summary covers only the currently captured windows and is not a substitute for independent out-of-sample validation.')}</small>
        </div>}
      </div>
      <div className="watch-replay-actions">{instruments.filter(i=>i.market==='crypto'&&i.symbol.endsWith('USDT')).map(instrument=>{
        const key=`${instrument.market}:${instrument.symbol}`,result=replayRows[key],ready=Boolean(snapshotRows[key]);
        return <article key={key}>
          <div><strong>{instrument.symbol}</strong><small>{result? t(`完整样本 ${result.summary.completed} / 候选 ${result.summary.total}`,`Completed ${result.summary.completed} / candidates ${result.summary.total}`):t('等待行情快照','Waiting for market snapshot')}</small></div>
          <button type="button" disabled={!enabled||!ready} onClick={()=>runReplay(instrument)}>{t('运行回放','Run replay')}</button>
          {result&&<div className="watch-replay-result">
            {result.error?<small>{result.error}</small>:<>
              <span>{t('胜率','Win rate')} <b>{result.summary.winRatePct===null?'—':`${result.summary.winRatePct.toFixed(1)}%`}</b></span>
              <span>{t('平均净R','Avg net R')} <b>{result.summary.averageNetR===null?'—':result.summary.averageNetR.toFixed(2)}</b></span>
              <span>{t('盈亏因子','Profit factor')} <b>{result.summary.profitFactor===null?'—':result.summary.profitFactor.toFixed(2)}</b></span>
              <span>{t('最大回撤R','Max drawdown R')} <b>{result.summary.maxDrawdownR.toFixed(2)}</b></span>
              <span>{t('排除样本','Excluded')} <b>{result.summary.total-result.summary.completed}</b></span>
              <small>{result.summary.completed<30?t('样本不足30笔，不参与策略排名。','Fewer than 30 completed trades; not eligible for ranking.'):t('达到最低样本门槛；仍需跨周期和成本敏感性验证。','Minimum sample reached; cross-timeframe and cost sensitivity checks remain necessary.')}</small>
              {result.groups.map(group=><small key={`${group.family}:${group.symbol}:${group.interval}`}>{group.family} · {group.completed} {t('笔','trades')} · {group.eligibleForRanking?t(`排名 ${group.rank}`,`Rank ${group.rank}`):t('样本不足','Insufficient sample')}</small>)}
            </>}
          </div>}
        </article>;
      })}</div>
    </section>}
  </section>;
}
