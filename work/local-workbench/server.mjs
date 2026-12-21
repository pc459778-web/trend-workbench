import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MarketError, getCandles, getOlderHistory, getWorkbenchLiveQuote, getJournalMinutes, getSpotFlow, getPerpetualMetrics, configureOkxPerpetualHistoryCache, getOkxPerpetualTradeDiagnostics, prewarmOkxPerpetualTrades, stopOkxPerpetualTradeCollector, scanBinanceUsdtPerpetuals, scanOkxUsdtPerpetuals, getBattleTape, searchInstruments, parseMarket, parseSearchMarket, parseInterval, normalizeSymbol, latestHistoryGap, resetMarketNetworkFailures, createOkxOpenInterestCollector } from './market-data.mjs';
import { createNetworkRouteMonitor } from './network-bootstrap.mjs';
import { createHistoryCache } from './history-cache.mjs';
import { createShortTermSignalLedger } from './short-term-signal-ledger.mjs';
import { createShortTermPaperLedger } from './short-term-paper-ledger.mjs';
import { trackPublishedSignals } from './short-term-signal-tracker.mjs';
import { loadModelAgents } from './ai-config.mjs';
import { evaluateRiskGate } from './ai-risk-gate.mjs';
import { detectSupportResistance } from './support-resistance.mjs';
import { analyzeShortTermEnergy } from './short-term-energy.mjs';
import { scanShortTermCandidates } from './short-term-candidate-scan.mjs';
import { runFullDebate } from './multi-model-debate.mjs';
import { createDebateAdapters } from './multi-model-provider-adapter.mjs';
import { buildDebateHardGates } from './ai-debate-gates.mjs';
import { evaluateMarketRegime } from './market-regime.mjs';

// Market adapters perform no requests at module load. Configure the existing
// user network route before starting the listener or making any market request.
const testMode=process.env.TREND_WORKBENCH_TEST_MODE==='1';
const checkNetworkRoute=createNetworkRouteMonitor({onRouteChange:resetMarketNetworkFailures});
if(!testMode)await checkNetworkRoute();

async function marketRequest(load){
  const route=await checkNetworkRoute();
  try{return await load();}catch(error){
    if(error instanceof MarketError&&error.status<500)throw error;
    // Retry once if the OS route changed during the failed request.
    if((await checkNetworkRoute(true)).revision===route.revision)throw error;
    return load();
  }
}

const appRoot=dirname(fileURLToPath(import.meta.url));
if(!testMode)configureOkxPerpetualHistoryCache(resolve(appRoot,'../../work/chan-market/.okx-history-backfill'));
const okxOpenInterestCollector=createOkxOpenInterestCollector({storageDir:resolve(appRoot,'.okx-open-interest')});
if(!testMode)void okxOpenInterestCollector.start().catch(error=>console.warn('[OKX OI] 启动失败，不影响服务：',error?.message||error));
const publicRoot=resolve(appRoot,'public');
// The packager replaces this literal. An old process must never read a new
// release identity from files that were replaced while it was running.
const buildId='unpackaged';
const portIndex=process.argv.indexOf('--port');
const requestedPort=portIndex<0?43127:Number(process.argv[portIndex+1]);
if(!Number.isInteger(requestedPort)||(requestedPort!==0&&requestedPort<1024)||requestedPort>65535)throw new Error('Invalid local port');
let port,origin;
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.ico':'image/x-icon','.png':'image/png','.json':'application/json; charset=utf-8','.wav':'audio/wav','.txt':'text/plain; charset=utf-8'};
const json=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
const windows=new Set();
let lastAiRequestAt=0;
// Server-owned short-lived snapshots prevent clients from fabricating debate provenance.
const recentDebateSnapshots=new Map();
function rememberDebateSnapshot(snapshotId,snapshot){
  const now=Date.now();
  for(const [key,value] of recentDebateSnapshots)if(now-value.generatedAt>30*60*1000)recentDebateSnapshots.delete(key);
  recentDebateSnapshots.set(snapshotId,snapshot);
  while(recentDebateSnapshots.size>100)recentDebateSnapshots.delete(recentDebateSnapshots.keys().next().value);
}
async function readJsonBody(req,maxBytes=8192){
  let body='',size=0;
  for await(const chunk of req){size+=chunk.length;if(size>maxBytes)throw new MarketError('请求内容过大。',413);body+=chunk.toString('utf8');}
  try{return JSON.parse(body||'{}');}catch{throw new MarketError('请求必须是有效JSON。',400);}
}
function urlPath(req){try{return new URL(req.url||'/',origin||'http://127.0.0.1').pathname;}catch{return '';}}
function buildAiEvidence(data,perpetual){
  const candles=data.candles.filter(c=>c.closed===true&&[c.time,c.open,c.high,c.low,c.close,c.volume].every(Number.isFinite));
  if(candles.length<30)throw new MarketError('有效已收盘K线不足30根，暂不进行大模型研判。',422);
  const last=candles.at(-1),recent=candles.slice(-20),prior=candles.slice(-50,-20);
  const closes=candles.slice(-21).map(c=>c.close);
  const returns=closes.slice(1).map((v,i)=>(v/closes[i]-1)*100);
  const avg=(a)=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
  const recentVol=avg(recent.map(c=>c.volume)),priorVol=avg(prior.map(c=>c.volume));
  const levels=detectSupportResistance(candles);
  const support=levels?.support??null,resistance=levels?.resistance??null;
  const technicalEvidence=[
    support? `确认摆动低点支撑区=${support.low}–${support.high}；中位=${support.midpoint}；触及次数=${support.touches}；强度=${support.strength}/100` : '未识别到满足重复触及条件的有效支撑区；不得臆造支撑价位。',
    resistance? `确认摆动高点压力区=${resistance.low}–${resistance.high}；中位=${resistance.midpoint}；触及次数=${resistance.touches}；强度=${resistance.strength}/100` : '未识别到满足重复触及条件的有效压力区；不得臆造压力价位。',
    `支撑压力计算ATR=${levels?.atr??'不可用'}；级别时间戳=${levels?.asOf??'不可用'}`,
    `最近20根收盘价变化=${((last.close/recent[0].close-1)*100).toFixed(3)}%`,
    `最近20根平均成交量=${recentVol}；此前30根平均成交量=${priorVol}；量能比=${priorVol>0?(recentVol/priorVol).toFixed(3):'不可用'}`,
    `最近20根单根收益率均值=${avg(returns).toFixed(4)}%；收益率样本数=${returns.length}`,
  ];
  return {symbol:data.instrument.symbol,timeframe:data.interval,asOf:Date.parse(data.asOf)||Date.now(),snapshot:{market:'crypto',source:data.source,delayNotice:data.delayNotice,lastCandle:{time:last.time,open:last.open,high:last.high,low:last.low,close:last.close,volume:last.volume},candlesUsed:candles.length,supportReference:support,resistanceReference:resistance,perpetual:perpetual??null,warnings:[...data.warnings,...(perpetual?.warnings??[])]},technicalEvidence};
}
function buildStrategyContext(data,perpetual,higher){
  const flowByTime=new Map((perpetual?.flow??[]).map(item=>[item.time,item]));
  const energyCandles=data.candles.map(candle=>{
    const flow=flowByTime.get(candle.time);
    return {...candle,...(flow?{takerBuyBase:flow.takerBuyBase,takerSellBase:flow.takerSellBase}:{})};
  });
  const energy=analyzeShortTermEnergy({candles:energyCandles,openInterest:perpetual?.openInterest??[],alignmentToleranceSeconds:perpetual?.venue==='OKX USDT-SWAP'?60:30});
  const higherInputs=higher.map(item=>({interval:item.interval,candles:item.data.candles}));
  const marketRegime=evaluateMarketRegime(data.candles);
  const candidates=scanShortTermCandidates({
    symbol:data.instrument.symbol,interval:data.interval,candles:data.candles,higher:higherInputs,marketRegime,
    energy:energy.status==='ready'?energy:undefined,
    fundingRate:perpetual?.fundingRate??null,derivativeVenue:perpetual?.venue,
  });
  return {
    marketRegime,
    energy:{status:energy.status,direction:energy.direction,score:energy.score,coveragePct:energy.coveragePct,
      priceChangePct:energy.priceChangePct,relativeVolume:energy.relativeVolume,takerImbalance:energy.takerImbalance,
      oiChangePct:energy.oiChangePct,oiAligned:energy.oiAligned,evidence:energy.evidence,warnings:energy.warnings},
    higherTimeframes:higher.map(item=>({interval:item.interval,source:item.data.source,asOf:item.data.asOf,
      latestClosedCandle:item.data.candles.filter(c=>c.closed===true).at(-1)?.time??null})),
    candidates:candidates.map(candidate=>({
      id:candidate.id,family:candidate.family,side:candidate.side,score:candidate.score,coveragePct:candidate.coveragePct,
      triggerPrice:candidate.triggerPrice,invalidationPrice:candidate.invalidationPrice,targetPrice:candidate.targetPrice,
      riskReward:candidate.riskReward,entryStatus:candidate.entryStatus,status:candidate.status,
      marketRegime:candidate.marketRegime,
      nearestSupport:candidate.nearestSupport??null,nearestResistance:candidate.nearestResistance??null,
      reasons:candidate.reasons,warnings:candidate.warnings,
    })),
    note:'候选扫描依据已收盘K线形态及多周期、量能、技术位和风险门槛；ready 仅表示条件齐备，仍须等待价格触发，不能视为已入场。',
  };
}


function emaDirection(candles){
  const closed=candles.filter(c=>c.closed===true&&Number.isFinite(c.close)).slice(-80);
  if(closed.length<30)return null;
  const calc=(period)=>{const alpha=2/(period+1);let value=closed.slice(0,period).reduce((s,c)=>s+c.close,0)/period;
    for(const candle of closed.slice(period))value=candle.close*alpha+value*(1-alpha);
    return value;};
  const fast=calc(9),slow=calc(21),last=closed.at(-1).close;
  if(last>fast&&fast>slow)return 'up';
  if(last<fast&&fast<slow)return 'down';
  return 'mixed';
}
function buildDebateEvidence(evidence){
  return evidence.technicalEvidence.map((value,index)=>({
    id:`evidence-${index+1}`,
    source:/支撑|压力|摆动高点|摆动低点/.test(value)?'structure':
      /合约|主动买|主动卖|持仓|OI|资金费率|能量/.test(value)?'derivatives':
      /K线|收盘|价格变化|成交量/.test(value)?'market-data':'indicator',
    observedAt:evidence.asOf,value,
  }));
}
function buildDebateGates(marketData,perpetual,higher,strategy,evidence){
  const closed=marketData.candles.filter(c=>c.closed===true&&[c.time,c.open,c.high,c.low,c.close,c.volume].every(Number.isFinite));
  const candidate=[...strategy.candidates].filter(item=>['long','short'].includes(item.side)&&item.status!=='filtered')
    .sort((a,b)=>b.score-a.score)[0]??null;
  const lastClosed=closed.at(-1)??null;
  const invalidated=Boolean(candidate&&lastClosed&&Number.isFinite(candidate.invalidationPrice)&&
    (candidate.side==='long'?lastClosed.close<=candidate.invalidationPrice:lastClosed.close>=candidate.invalidationPrice));
  const higherTimeframes=higher.map(item=>({
    interval:item.interval,direction:emaDirection(item.data.candles),
    fresh:Number.isFinite(Date.parse(item.data.asOf))&&Date.now()-Date.parse(item.data.asOf)<=({ '1h':7200000,'4h':28800000 }[item.interval]??0),
  }));
  const entry=null; // No independent server-side entry-trigger confirmation source is wired yet; fail closed.
  return buildDebateHardGates({
    asOf:evidence.asOf,interval:marketData.interval,closedCandleCount:closed.length,
    latestClosedCandleTime:closed.length?closed.at(-1).time*1000:null,
    energy:{status:strategy.energy.status,score:strategy.energy.score,coveragePct:strategy.energy.coveragePct,oiAligned:strategy.energy.oiAligned===true},
    higherTimeframes,candidate:candidate?{side:candidate.side,riskReward:candidate.riskReward,status:candidate.status,invalidated}:null,
    entry,
    marketRegime:strategy.marketRegime,
  });
}

const archive=createHistoryCache({getCandles,getOlderHistory,latestHistoryGap});
const signalLedger=createShortTermSignalLedger();
const paperLedger=createShortTermPaperLedger({filename:testMode?':memory':undefined});
let signalTrackerBusy=false;
async function runSignalTracker(){
  if(signalTrackerBusy)return;
  signalTrackerBusy=true;
  try{
    const result=await trackPublishedSignals({
      ledger:signalLedger,
      paperLedger,
      getCandles,
      onError:(error,context)=>console.warn('[Signal tracker] 行情跟踪暂不可用，保留信号状态稍后重试：',context,error?.message||error),
    });
    if(result.entered||result.won||result.lost||result.ambiguous||result.dataGap)
      console.log('[Signal tracker] 模拟生命周期更新：',result);
  }catch(error){
    console.warn('[Signal tracker] 本轮跟踪失败，稍后重试：',error?.message||error);
  }finally{
    signalTrackerBusy=false;
  }
}
let signalTrackerTimer;
// HTTP integration tests exercise lifecycle transitions deterministically; do not
// let the background market-data tracker race those explicit test requests.
if(!testMode){
  signalTrackerTimer=setInterval(()=>{void runSignalTracker();},15000);
  signalTrackerTimer.unref?.();
  void runSignalTracker();
}
const signalLedgerBackupTimer=setInterval(()=>{
  try{
    const backup=signalLedger.backup();
    console.log(`[信号账本] 自动备份完成：${backup.path} · signals=${backup.counts.signals} · rejections=${backup.counts.rejections}`);
  }catch(error){
    console.warn('[信号账本] 自动备份失败，原账本保持不变：',error?.message||error);
  }
  try{
    const backup=paperLedger.backup();
    if(!backup.skipped)console.log(`[模拟账户] 自动备份完成：${backup.path} · positions=${backup.counts.positions} · events=${backup.counts.events}`);
  }catch(error){
    console.warn('[模拟账户] 自动备份失败，原账本保持不变：',error?.message||error);
  }
},6*60*60*1000);
signalLedgerBackupTimer.unref();
let exitTimer;
function shutdown(){
  console.log('No workbench windows remain. Stopping local service.');
  for(const window of windows)window.end();
  stopOkxPerpetualTradeCollector();
  if(!testMode)okxOpenInterestCollector.stop();
  clearInterval(signalTrackerTimer);
  clearInterval(signalLedgerBackupTimer);
  try{
    const backup=signalLedger.backup();
    console.log(`[信号账本] 退出前备份完成：${backup.path} · signals=${backup.counts.signals} · rejections=${backup.counts.rejections}`);
  }catch(error){
    console.warn('[信号账本] 退出前备份失败，原账本保持不变：',error?.message||error);
  }
  try{
    const backup=paperLedger.backup();
    if(!backup.skipped)console.log(`[模拟账户] 退出前备份完成：${backup.path} · positions=${backup.counts.positions} · events=${backup.counts.events}`);
  }catch(error){
    console.warn('[模拟账户] 退出前备份失败，原账本保持不变：',error?.message||error);
  }
  signalLedger.close();
  paperLedger.close();
  server.closeAllConnections();
  server.close(()=>process.exit(0));
  setTimeout(()=>process.exit(0),1000).unref();
}
function scheduleExit(ms){clearTimeout(exitTimer);exitTimer=setTimeout(shutdown,ms);}

const server=http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Frame-Options','DENY');
  // Loopback binding and an exact Host/Origin prevent unrelated web pages from
  // using the desktop service and its locally configured data feeds.
  if(![`127.0.0.1:${port}`,`localhost:${port}`].includes(req.headers.host||''))return json(res,403,{error:'Local host only'});
  if(req.headers.origin&&![origin,`http://localhost:${port}`].includes(req.headers.origin))return json(res,403,{error:'Local origin only'});
  const requestPath=urlPath(req);
  const signalLifecyclePost=req.method==='POST'&&/^\/api\/short-term-signals\/[^/]+\/(entry|settlement|ambiguous|unentered)$/.test(requestPath);
  if(req.method!=='GET'&&req.method!=='HEAD'&&!(req.method==='POST'&&(signalLifecyclePost||['/api/ai-consensus','/api/okx-trade-prewarm','/api/short-term-signals','/api/short-term-signal-rejections'].includes(requestPath))))return json(res,405,{error:'Method not allowed'});
  try{
    const url=new URL(req.url||'/',origin);
    if(url.pathname==='/health')return json(res,200,{app:'trend-workbench',version:'VERSION_FROM_PACKAGE',buildId,pid:process.pid,activeWindows:windows.size,autoExit:false});
    if(url.pathname==='/session'){
      if(req.method!=='GET')return json(res,405,{error:'GET required'});
      clearTimeout(exitTimer);
      windows.add(res);
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive','X-Accel-Buffering':'no'});
      res.write('event: connected\ndata: local-workbench\n\n');
      const heartbeat=setInterval(()=>res.write(': keepalive\n\n'),15000);
      res.on('close',()=>{clearInterval(heartbeat);windows.delete(res);clearTimeout(exitTimer);});
      return;
    }
    if(url.pathname==='/api/ai-status'){
      if(req.method!=='GET')return json(res,405,{error:'GET required'});
      const {agents,warnings}=loadModelAgents();
      const independentModels=new Set(agents.filter(agent=>agent.isLocal===true).map(agent=>`${new URL(agent.endpoint).origin}/${agent.model}`)).size;
      const debateReady=independentModels>=3;
      return json(res,200,{mode:'local-only',allowRemoteModels:false,configuredModels:agents.length,independentModels,roles:agents.map(agent=>agent.role),ready:debateReady,debateReady,warnings});
    }
    if(url.pathname==='/api/ai-consensus'){
      if(req.method!=='POST')return json(res,405,{error:'POST required'});
      if(Date.now()-lastAiRequestAt<10000)return json(res,429,{error:'大模型研判请求过于频繁，请稍后再试。'});
      lastAiRequestAt=Date.now();
      if(!String(req.headers['content-type']||'').toLowerCase().startsWith('application/json'))throw new MarketError('请求必须使用 application/json。',415);
      const body=await readJsonBody(req);
      const symbol=typeof body.symbol==='string'?body.symbol.trim().toUpperCase():'';
      const interval=typeof body.interval==='string'?body.interval:'15m';
      if(!/^[A-Z0-9]{4,30}$/.test(symbol)||!symbol.endsWith('USDT'))throw new MarketError('目前大模型研判仅支持USDT加密交易对。',400);
      if(!['5m','15m','1h','4h'].includes(interval))throw new MarketError('研判周期仅支持5m、15m、1h、4h。',400);
      const {agents,warnings}=loadModelAgents();
      if(agents.length<3)return json(res,503,{error:'可用分析模型不足3个。请在本机配置至少3个不同的 Ollama 模型。',configuredModels:agents.length,warnings});
      const marketData=await marketRequest(()=>getCandles('crypto',symbol,interval,220));
      let perpetual=null;
      if(interval==='5m'||interval==='15m'){
        try{
          perpetual=await marketRequest(()=>getPerpetualMetrics(new URLSearchParams({symbol,interval,venue:'okx'})));
          if(perpetual.venue==='OKX USDT-SWAP'&&perpetual.symbol==='BTCUSDT'){
            const samples=await okxOpenInterestCollector.getSamples();
            perpetual.openInterest=samples.flatMap(sample=>{
              const time=Number(sample.ts)/1000;
              const openInterestUsd=Number(sample.oiUsd);
              return Number.isFinite(time)&&time>0&&Number.isFinite(openInterestUsd)&&openInterestUsd>0
                ?[{time,openInterestUsd,timestampBasis:'observation'}]:[];
            });
          }
        }
        catch(error){perpetual={status:'unavailable',warnings:[error instanceof Error?error.message:'合约能量数据暂不可用。']};}
      }
      const evidence=buildAiEvidence(marketData,perpetual);
      const higher=[];
      if(interval==='5m'||interval==='15m'){
        for(const higherInterval of ['1h','4h']){
          const higherData=await marketRequest(()=>getCandles('crypto',symbol,higherInterval,120));
          higher.push({interval:higherInterval,data:higherData});
        }
      }
      const strategy=buildStrategyContext(marketData,perpetual,higher);
      evidence.technicalEvidence.push(
        `市场状态：版本=${strategy.marketRegime.version}；状态=${strategy.marketRegime.state}；方向=${strategy.marketRegime.direction}；ADX=${strategy.marketRegime.adx ?? '不可用'}；ATR%=${strategy.marketRegime.atrPct ?? '不可用'}；波动分位=${strategy.marketRegime.volatilityPercentile ?? '样本不足'}；有效K线=${strategy.marketRegime.samples}；状态=${strategy.marketRegime.status}`,
        `能量总览：状态=${strategy.energy.status}；方向=${strategy.energy.direction}；一致性评分=${strategy.energy.score ?? '不可用'}；评分含义=证据方向一致性，不是胜率；覆盖率=${strategy.energy.coveragePct}%`,
        `价格能量：价格变化=${strategy.energy.priceChangePct ?? '不可用'}%；`,
        `成交量能量：相对成交量=${strategy.energy.relativeVolume ?? '不可用'}；不可用不代表中性`,
        `主动订单流：主动买卖失衡=${strategy.energy.takerImbalance ?? '不可用'}；不可用不代表中性`,
        `未平仓量OI：变化=${strategy.energy.oiChangePct ?? '不可用'}%；时间对齐=${strategy.energy.oiAligned ? '通过' : '未通过'}；未通过不得用于方向确认`,
        `能量证据明细：${strategy.energy.evidence.join('；') || '无'}`,
        `能量数据警告：${strategy.energy.warnings.join('；') || '无'}`,
        ...strategy.higherTimeframes.map(item => {
          const source = higher.find(row => row.interval === item.interval);
          const direction = source ? emaDirection(source.data.candles) : null;
          return `高周期趋势：周期=${item.interval}；EMA方向=${direction ?? '不可用'}；数据源=${item.source ?? '未知'}；最新已收盘K线=${item.latestClosedCandle ?? '无'}；数据时间=${item.asOf ?? '未知'}`;
        }),
        `候选扫描总览：候选数量=${strategy.candidates.length}`,
        ...strategy.candidates.map(item =>
          `策略候选：ID=${item.id}；类型=${item.family}；方向=${item.side}；评分=${item.score}；覆盖率=${item.coveragePct}%；触发价=${item.triggerPrice ?? '不可用'}；失效价=${item.invalidationPrice ?? '不可用'}；目标价=${item.targetPrice ?? '不可用'}；风险收益比=${item.riskReward ?? '不可用'}；入场状态=${item.entryStatus}；过滤状态=${item.status}；理由=${(item.reasons ?? []).join('、') || '无'}；警告=${(item.warnings ?? []).join('、') || '无'}`
        ),
        `入场限制：候选扫描仅表示条件齐备；尚无独立的已收盘K线触发确认，不得视为已入场或自动下单。`,
      );
      const pricedAgents=agents.filter(agent=>agent.isLocal===true&&Number.isFinite(agent.estimatedCostUsdPerCall)&&agent.estimatedCostUsdPerCall>=0);
      const independentModels=new Set(pricedAgents.map(agent=>`${new URL(agent.endpoint).origin}/${agent.model}`)).size;
      if(independentModels<3)return json(res,503,{error:'完整辩论至少需要3个真实独立、已配置的本地模型（零API费用）。',configuredModels:agents.length,independentModels,warnings});
      const modelEvidence=buildDebateEvidence(evidence);
      const snapshotId=`${symbol}:${interval}:${evidence.asOf}:${marketData.candles.filter(c=>c.closed===true).at(-1)?.time??'no-closed-candle'}`;
      const gates=buildDebateGates(marketData,perpetual,higher,strategy,evidence);
      const adapters=createDebateAdapters(pricedAgents);
      const adjudicatorCost=adapters.adjudicator.estimatedCostUsdPerCall;
      const totalIndependentCost=adapters.providers.reduce((sum,provider)=>sum+provider.estimatedCostUsdPerCall,0);
      const challengeBudget=[...adapters.providers].map(provider=>provider.estimatedCostUsdPerCall).sort((a,b)=>b-a).slice(0,3).reduce((sum,cost)=>sum+cost,0);
      const debate=await runFullDebate({
        snapshotId,evidence:modelEvidence,providers:adapters.providers,adjudicator:adapters.adjudicator,gates,
        budget:{maxCalls:Math.min(5,adapters.providers.length),maxConcurrent:1,timeoutMs:45000,
          maxEstimatedCostUsd:totalIndependentCost+challengeBudget+adjudicatorCost,maxChallengeCalls:Math.min(3,adapters.providers.length),
          maxChallengeCostUsd:challengeBudget,adjudicationCostUsd:adjudicatorCost,
          minimumIndependentModels:3,challengeTimeoutMs:45000,adjudicationTimeoutMs:45000},
      });
      const side=debate.result.side;
      const direction=debate.result.approved?(side==='long'?'LONG':'SHORT'):'NEUTRAL';
      const riskGate=evaluateRiskGate(direction,marketData.candles.filter(c=>c.closed===true));
      const status=debate.result.consensus==='insufficient'?'INSUFFICIENT':
        debate.result.consensus==='mixed'?'CONFLICT':
        debate.result.approved&&riskGate.status==='PASS'?'AGREED':'CONFLICT';
      const confidence=debate.independent.length?Math.round(debate.independent.reduce((sum,item)=>sum+item.confidence,0)/debate.independent.length*100):0;
      const agreement=debate.independent.length&&debate.result.consensus==='aligned'?100:0;
      const opinions=debate.independent.map(item=>({agentId:item.modelId,providerModelId:item.providerModelId,role:item.role,direction:item.side==='long'?'LONG':item.side==='short'?'SHORT':'NEUTRAL',confidence:Math.round(item.confidence*100),reasons:[item.thesis],risks:item.risks,invalidation:[]}));
      const summary=debate.result.approved&&riskGate.status==='PASS'?'多模型辩论通过且独立风险规则通过。':
        [...debate.result.blockedBy,...(riskGate.status==='PASS'?[]:riskGate.reasons)].join('；')||'模型辩论未达到可执行门槛，保持观望。';
      const generatedAt=Date.now();
      const debateResponse={status,direction,confidence,agreement,opinions,summary,errors:debate.errors.map(message=>({agentId:'debate',message})),
        generatedAt,engineMode:'adversarial-debate',debate:{snapshotId,independent:debate.independent,challenges:debate.challenges,proposal:debate.proposal,result:debate.result,logs:debate.logs,estimatedCostUsd:debate.estimatedCostUsd,gates},
        riskGate,strategy,evidence:{symbol:evidence.symbol,timeframe:evidence.timeframe,asOf:evidence.asOf,source:marketData.source,technicalEvidence:evidence.technicalEvidence,perpetualStatus:perpetual?.status??'not-requested'},
        configWarnings:warnings,disclaimer:'多模型辩论仅为研究意见，不是交易指令。入场确认日志当前未接入服务端，因此入场硬门槛默认阻断；不会据此自动下单或推送交易信号。'};
      rememberDebateSnapshot(snapshotId,debateResponse);
      return json(res,200,debateResponse);
    }
    if(url.pathname==='/api/short-term-signals'&&req.method==='POST'){
      if(!String(req.headers['content-type']||'').toLowerCase().includes('application/json'))
        throw new MarketError('请求必须使用 application/json。',415);

      const body=await readJsonBody(req,32768);
      if(!body||!Array.isArray(body.signals)||body.signals.length<1||body.signals.length>100)
        throw new MarketError('signals 必须是 1 到 100 条信号的数组。',400);

      const now=Date.now();
      const families=new Set(['momentum-burst','trend-pullback','breakout-retest']);
      const prepared=body.signals.map((item,index)=>{
        if(!item||typeof item!=='object'||Array.isArray(item))
          throw new MarketError(`第 ${index+1} 条信号格式无效。`,400);

        const {id,symbol,interval,family,side,score,coveragePct,
          triggerPrice,invalidationPrice,targetPrice,riskReward,asOf,
          reasons,warnings,status,entryStatus,debateSnapshotId}=item;
        let debateEvidence=null;
        let debateWarning='';
        if(debateSnapshotId!==undefined){
          if(typeof debateSnapshotId!=='string'||!debateSnapshotId||debateSnapshotId.length>240)
            throw new MarketError(`第 ${index+1} 条信号辩论快照 ID 无效。`,400);
          const snapshot=recentDebateSnapshots.get(debateSnapshotId);
          if(!snapshot||Date.now()-snapshot.generatedAt>30*60*1000){
            debateWarning='辩论快照不存在或已过期；信号正常记录，但未关联辩论证据。';
          }else if(snapshot.evidence?.symbol!==symbol||snapshot.evidence?.timeframe!==interval){
            debateWarning='辩论快照标的或周期不匹配；信号正常记录，但未关联辩论证据。';
          }else if(snapshot.strategy?.candidates?.some(candidate=>candidate.id===id)){
            debateEvidence={snapshotId:debateSnapshotId,generatedAt:snapshot.generatedAt,status:snapshot.status,direction:snapshot.direction,
              consensus:snapshot.debate?.result?.consensus??'insufficient',approved:snapshot.debate?.result?.approved===true,
              independent:snapshot.debate?.independent??[],challenges:snapshot.debate?.challenges??[],
              proposal:snapshot.debate?.proposal??null,result:snapshot.debate?.result??null,gates:snapshot.debate?.gates??{}};
          }else{
            debateWarning='辩论快照未包含该候选的精确 ID；信号正常记录，但未建立关联。';
          }
        }

        if(typeof symbol!=='string'||! /^[A-Z0-9]{2,30}USDT$/.test(symbol))
          throw new MarketError(`第 ${index+1} 条信号标的无效。`,400);
        if(!['5m','15m'].includes(interval)||!families.has(family)||!['long','short'].includes(side))
          throw new MarketError(`第 ${index+1} 条信号周期、类型或方向无效。`,400);
        if(status!=='watch')
          throw new MarketError(`第 ${index+1} 条信号不是有效 watch 候选。`,400);
        if(typeof id!=='string'||id!==[symbol,interval,family,asOf,side].join(':')||id.length>240)
          throw new MarketError(`第 ${index+1} 条信号 ID 与行情快照不匹配。`,400);
        if(!Number.isSafeInteger(asOf)||asOf<=0)
          throw new MarketError(`第 ${index+1} 条信号 K 线时间无效。`,400);

        const ageSeconds=now/1000-asOf;
        const maxAge=interval==='5m'?600:1800;
        if(ageSeconds < -60 || ageSeconds > maxAge)
          throw new MarketError(`第 ${index+1} 条信号行情已过期或时间超前。`,422);

        for(const [name,value] of Object.entries({
          score,coveragePct,triggerPrice,invalidationPrice,targetPrice,riskReward
        })){
          if(!Number.isFinite(value))
            throw new MarketError(`第 ${index+1} 条信号 ${name} 无效。`,400);
        }
        if(score<0||score>100||coveragePct<0||coveragePct>100||
          triggerPrice<=0||invalidationPrice<=0||targetPrice<=0||riskReward<2)
          throw new MarketError(`第 ${index+1} 条信号评分、价格或盈亏比不符合要求。`,422);

        if(!Array.isArray(reasons)||!Array.isArray(warnings)||
          reasons.length>12||warnings.length>12||
          [...reasons,...warnings].some(value=>typeof value!=='string'||value.length>240))
          throw new MarketError(`第 ${index+1} 条信号证据或警告格式无效。`,400);

        const risk=side==='long'
          ?triggerPrice-invalidationPrice
          :invalidationPrice-triggerPrice;
        const reward=side==='long'
          ?targetPrice-triggerPrice
          :triggerPrice-targetPrice;
        const actualRR=reward/risk;

        if(!(risk>0)||!Number.isFinite(actualRR)||actualRR<2-1e-9)
          throw new MarketError(`第 ${index+1} 条信号实际盈亏比不足 2R。`,422);

        return {
          id,symbol,interval,family,side,score,
          generatedAt:now,
          triggerPrice,invalidationPrice,targetPrice,
          evidence:{
            source:'local-watch-monitor',
            candleTime:asOf,
            coveragePct,
            riskReward:actualRR,
            entryStatus:entryStatus==='ready'?'client-ready-unverified':entryStatus,
            reasons,
            ...(debateEvidence?{debate:debateEvidence}:{}),
          },
          warnings:[
            ...warnings,
            ...(entryStatus==='ready'?['客户端 ready 状态未经服务端入场确认，不代表已入场。']:[]),
            ...(debateWarning?[debateWarning]:[]),
          ],
        };
      });

      const unique=new Set();
      for(const item of prepared){
        if(unique.has(item.id))
          throw new MarketError('同一批次包含重复信号 ID。',400);
        unique.add(item.id);
      }

      const results=prepared.map(item=>signalLedger.publish(item));
      const inserted=results.filter(item=>item.inserted).length;
      return json(res,200,{
        accepted:prepared.length,
        inserted,
        duplicates:prepared.length-inserted,
        signals:results.map(item=>item.record),
        stats:signalLedger.stats(),
      });
    }

    if(url.pathname==='/api/paper-trading'&&req.method==='GET'){
      return json(res,200,{
        summary:paperLedger.summary(),
        trades:paperLedger.list({limit:100}),
        events:paperLedger.events({limit:100}),
      });
    }

    if(url.pathname==='/api/short-term-signals'&&req.method==='GET'){
      const rawLimit=Number(url.searchParams.get('limit')||'100');
      if(!Number.isInteger(rawLimit)||rawLimit<1||rawLimit>1000)
        throw new MarketError('limit 必须是 1 到 1000 之间的整数。',400);
      const status=(url.searchParams.get('status')||'').trim();
      const signals=signalLedger.list({limit:rawLimit,...(status?{status}:{})});
      const stats=signalLedger.stats();
      return json(res,200,{asOf:Date.now(),signals,stats});
    }

    const lifecycleMatch=url.pathname.match(/^\/api\/short-term-signals\/([^/]+)\/(entry|settlement|ambiguous|unentered)$/);
    if(lifecycleMatch&&req.method==='POST'){
      if(!String(req.headers['content-type']||'').toLowerCase().startsWith('application/json'))
        throw new MarketError('请求必须使用 application/json。',415);
      let id;
      try{id=decodeURIComponent(lifecycleMatch[1]);}catch{throw new MarketError('信号 ID 编码无效。',400);}
      if(!id||id.length>240||id.includes('\0')||id.includes('\\'))throw new MarketError('信号 ID 无效。',400);
      const body=await readJsonBody(req,8192);
      const action=lifecycleMatch[2];
      let record;
      if(action==='entry'){
        if(!Number.isFinite(body.price)||body.price<=0)
          throw new MarketError('模拟入场价格必须是有效正数。',400);
        record=signalLedger.confirmEntry(id,{price:body.price,at:Date.now()});
        var paperResult=paperLedger.openFromSignal(record);
      }else if(action==='settlement'){
        if(!['won','lost'].includes(body.result)||!Number.isFinite(body.price)||body.price<=0)
          throw new MarketError('结算结果或模拟退出价格无效。',400);
        if(body.reason!==undefined&&(typeof body.reason!=='string'||body.reason.length>1000))
          throw new MarketError('结算原因最多 1000 个字符。',400);
        record=signalLedger.settle(id,{result:body.result,price:body.price,at:Date.now(),reason:body.reason||''});
        var paperResult=paperLedger.closeFromSignal(id,{result:body.result,price:body.price,at:record.settled_at,reason:body.reason||''});
      }else if(action==='ambiguous'){
        if(body.reason!==undefined&&(typeof body.reason!=='string'||body.reason.length>1000))
          throw new MarketError('原因最多 1000 个字符。',400);
        record=signalLedger.markAmbiguous(id,{at:Date.now(),reason:body.reason||'行情结果无法可靠判定。'});
        var paperResult=record.entry_price?paperLedger.markReview(id,{at:record.settled_at,reason:body.reason||'行情结果无法可靠判定。',evidence:record.evidence}):null;
      }else{
        if(!['expired','untriggered','data_gap','ambiguous'].includes(body.status))
          throw new MarketError('未入场结束状态无效。',400);
        record=signalLedger.markUnentered(id,body.status);
      }
      return json(res,200,{saved:true,simulationOnly:true,record,stats:signalLedger.stats(),paper:paperResult??null,paperSummary:paperLedger.summary()});
    }
    if(url.pathname==='/api/short-term-signal-rejections'&&req.method==='POST'){
      if(!String(req.headers['content-type']||'').toLowerCase().startsWith('application/json'))
        throw new MarketError('请求必须使用 application/json。',415);
      const body=await readJsonBody(req,16384);
      if(!body||!body.signal||typeof body.signal!=='object'||Array.isArray(body.signal))
        throw new MarketError('缺少有效的 signal 对象。',400);
      if(!Number.isInteger(body.httpStatus)||body.httpStatus<400||body.httpStatus>599)
        throw new MarketError('httpStatus 必须是 400 至 599 的整数。',400);
      if(typeof body.reason!=='string'||body.reason.length>2000)
        throw new MarketError('reason 必须是最多 2000 字符的字符串。',400);
      const rejection=signalLedger.recordRejection({
        signal:body.signal,
        httpStatus:body.httpStatus,
        reason:body.reason,
      });
      return json(res,201,{saved:true,rejection,stats:signalLedger.rejectionStats()});
    }
    if(url.pathname==='/api/short-term-signal-rejections'&&req.method==='GET'){
      const limit=Number(url.searchParams.get('limit')||'100');
      if(!Number.isInteger(limit)||limit<1||limit>1000)
        throw new MarketError('limit 必须是 1 到 1000 之间的整数。',400);
      return json(res,200,{
        asOf:Date.now(),
        rejections:signalLedger.listRejections({limit}),
        stats:signalLedger.rejectionStats(),
      });
    }

    if(url.pathname==='/api/search'){
      const q=url.searchParams.get('q')||'';
      if(q.length>60)throw new MarketError('搜索内容最多60个字符。',400);
      const market=parseSearchMarket(url.searchParams.get('market'));
      return json(res,200,await marketRequest(()=>searchInstruments(market,q)));
    }
    if(url.pathname==='/api/live-quote')return json(res,200,await marketRequest(()=>getWorkbenchLiveQuote(url.searchParams)));
    if(url.pathname==='/api/battle'){
      try{return json(res,200,await marketRequest(()=>getBattleTape(url.searchParams)));}
      catch(error){if(error instanceof RangeError)throw new MarketError(error.message,400);throw error;}
    }
    if(url.pathname==='/api/history')return json(res,200,await marketRequest(()=>archive.older(url.searchParams)));
    if(url.pathname==='/api/candles'||url.pathname==='/api/cached-candles'){
      const market=parseMarket(url.searchParams.get('market'));
      const interval=parseInterval(url.searchParams.get('interval')||'1d',market);
      const symbol=url.searchParams.get('symbol');
      if(!symbol)throw new MarketError('缺少标的代码。',400);
      const limit=Number(url.searchParams.get('limit')||'800');
      if(!Number.isInteger(limit)||limit<1||limit>2000)throw new MarketError('K线数量须为1至2000。',400);
      const normalized=normalizeSymbol(market,symbol);
      if(url.pathname==='/api/cached-candles'){
        const snapshot=archive.preview(market,normalized,interval,Math.min(1000,limit));
        return json(res,snapshot?200:404,snapshot??{error:'没有已保存的历史K线。'});
      }
      return json(res,200,await marketRequest(()=>archive.candles(market,normalized,interval,limit)));
    }
    if(url.pathname==='/api/perpetual-universe'){
      const venue=(url.searchParams.get('venue')||'binance').trim().toLowerCase();
      const limit=Number(url.searchParams.get('limit')||'100');
      const minQuoteVolume24h=Number(url.searchParams.get('minQuoteVolume24h')||'10000000');
      const minTrades24h=Number(url.searchParams.get('minTrades24h')||'500');
      const maxAbsPriceChangePct24h=Number(url.searchParams.get('maxAbsPriceChangePct24h')||'50');
      try{
        if(venue==='okx')return json(res,200,{
          source:'OKX US /api/v5 public instruments + market tickers (linear USDT swaps)',
          asOf:Date.now(),
          candidates:await marketRequest(()=>scanOkxUsdtPerpetuals({limit,minQuoteVolume24h,maxAbsPriceChangePct24h}))
        });
        if(venue!=='binance')throw new RangeError('合约扫描交易所仅支持binance或okx。');
        return json(res,200,{
          source:'Binance USDⓈ-M exchangeInfo + 24h ticker + best bid/ask book ticker',
          asOf:Date.now(),
          candidates:await marketRequest(()=>scanBinanceUsdtPerpetuals({limit,minQuoteVolume24h,minTrades24h,maxAbsPriceChangePct24h}))
        });
      }catch(error){if(error instanceof RangeError)throw new MarketError(error.message,400);throw error;}
    }
    if(url.pathname==='/api/okx-trade-prewarm'){
      if(req.method!=='POST')return json(res,405,{error:'POST required'});
      const body=await readJsonBody(req);
      if(!body||typeof body!=='object'||!Array.isArray(body.symbols)||body.symbols.length>20)
        throw new MarketError('预热请求必须包含最多20个交易对。',400);
      if(body.symbols.some(symbol=>typeof symbol!=='string'||! /^[A-Z0-9]{2,26}USDT$/.test(symbol)))
        throw new MarketError('预热交易对格式无效。',400);
      const symbols=[...new Set(body.symbols)];
      if(!symbols.length)throw new MarketError('没有可预热的交易对。',400);
      const response=await marketRequest(()=>fetch('https://www.okx.com/api/v5/public/instruments?instType=SWAP',{
        method:'GET',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(7000),
        headers:{Accept:'application/json'}
      }));
      if(!response.ok)throw new MarketError('OKX合约规格读取失败。',502,response.status);
      const payload=await response.json();
      if(payload?.code!=='0'||!Array.isArray(payload.data))
        throw new MarketError('OKX未返回有效的永续合约规格。',502);
      const metadata=new Map(payload.data.filter(row=>row&&typeof row.instId==='string').map(row=>[row.instId,row]));
      const started=[],rejected=[];
      for(const symbol of symbols){
        const baseCcy=symbol.slice(0,-4);
        const instId=baseCcy+'-USDT-SWAP';
        const meta=metadata.get(instId);
        const ctVal=Number(meta?.ctVal),ctMult=Number(meta?.ctMult);
        const valid=Boolean(meta&&meta.state==='live'&&meta.settleCcy==='USDT'&&
          meta.ctType==='linear'&&meta.ctValCcy===baseCcy&&
          Number.isFinite(ctVal)&&ctVal>0&&Number.isFinite(ctMult)&&ctMult>0);
        if(valid&&prewarmOkxPerpetualTrades(instId,ctVal,ctMult))started.push(symbol);
        else rejected.push(symbol);
      }
      return json(res,200,{venue:'OKX USDT-SWAP',asOf:Date.now(),started,rejected});
    }
    if(url.pathname==='/api/okx-open-interest'){
      if(req.method!=='GET')return json(res,405,{error:'GET required'});
      return json(res,200,{
        venue:'OKX US',
        instId:'BTC-USDT-SWAP',
        timestampBasis:'unknown',
        samples:await okxOpenInterestCollector.getSamples(),
        diagnostics:okxOpenInterestCollector.getDiagnostics()
      });
    }
    if(url.pathname==='/api/okx-trade-diagnostics'){
      return json(res,200,{
        venue:'OKX US',
        asOf:Date.now(),
        states:getOkxPerpetualTradeDiagnostics()
      });
    }
    if(url.pathname==='/api/perpetual-metrics'){
      try{
        const metrics=await marketRequest(()=>getPerpetualMetrics(url.searchParams));
        if(metrics.venue==='OKX USDT-SWAP'&&metrics.symbol==='BTCUSDT'){
          const samples=await okxOpenInterestCollector.getSamples();
          metrics.openInterest=samples.flatMap(sample=>{
            const time=Number(sample.ts)/1000;
            const openInterestUsd=Number(sample.oiUsd);
            return Number.isFinite(time)&&time>0&&Number.isFinite(openInterestUsd)&&openInterestUsd>0
              ?[{time,openInterestUsd,timestampBasis:'observation'}]:[];
          });
        }
        return json(res,200,metrics);
      }
      catch(error){if(error instanceof RangeError)throw new MarketError(error.message,400);throw error;}
    }
    if(url.pathname==='/api/spot-flow'||url.pathname==='/api/journal-minutes'){
      try{
        await checkNetworkRoute();
        const load=url.pathname==='/api/spot-flow'?getSpotFlow:getJournalMinutes;
        return json(res,200,await load(url.searchParams));
      }catch(error){
        if(error instanceof RangeError)throw new MarketError(error.message,400);
        throw error;
      }
    }
    if(url.pathname.startsWith('/api/'))return json(res,404,{error:'Unknown endpoint'});
    let decoded;
    try{decoded=decodeURIComponent(url.pathname);}catch{return json(res,400,{error:'Invalid URL'});}
    if(decoded.includes('\\')||decoded.includes('\0'))return json(res,400,{error:'Invalid path'});
    const asset=resolve(publicRoot,'.'+(decoded==='/'?'/index.html':decoded));
    const rel=relative(publicRoot,asset);
    if(rel.startsWith('..')||!rel)return json(res,404,{error:'Not found'});
    const info=await stat(asset);
    if(!info.isFile())return json(res,404,{error:'Not found'});
    const type=mime[extname(asset)];
    if(!type)return json(res,404,{error:'Not found'});
    res.writeHead(200,{'Content-Type':type,'Content-Length':info.size,'Cache-Control':'no-cache'});
    res.end(req.method==='HEAD'?undefined:await readFile(asset));
  }catch(error){
    if(error?.code==='ENOENT')return json(res,404,{error:'Not found'});
    const status=error instanceof MarketError?error.status:502;
    json(res,status,{error:error instanceof Error?error.message:'本机服务暂时无法取得行情。'});
  }
});
server.requestTimeout=60000;
server.headersTimeout=15000;
server.on('error',error=>{console.error(error.code||error.message);process.exitCode=1;});
server.listen(requestedPort,'127.0.0.1',()=>{
  port=server.address().port;
  origin=`http://127.0.0.1:${port}`;
  if(process.argv.includes('--announce-ready'))console.log(`TREND_WORKBENCH_READY ${port}`);
  console.log(`Trend Workbench ${origin} · pid ${process.pid}`);

});

if(!testMode)void (async()=>{
  const response=await marketRequest(()=>fetch('https:'+'/www.okx.com/api/v5/public/instruments?instType=SWAP',{
    method:'GET',credentials:'omit',redirect:'error',
    signal:AbortSignal.timeout(7000),headers:{Accept:'application/json'}
  }));
  if(!response.ok)throw new Error(`OKX合约规格读取失败：HTTP ${response.status}`);
  const payload=await response.json();
  if(payload?.code!=='0'||!Array.isArray(payload.data))throw new Error('OKX未返回有效永续合约规格');
  const meta=payload.data.find(row=>row?.instId==='BTC-USDT-SWAP');
  const ctVal=Number(meta?.ctVal),ctMult=Number(meta?.ctMult);
  const valid=Boolean(meta&&meta.state==='live'&&meta.settleCcy==='USDT'&&meta.ctType==='linear'&&meta.ctValCcy==='BTC'&&Number.isFinite(ctVal)&&ctVal>0&&Number.isFinite(ctMult)&&ctMult>0);
  if(!valid)throw new Error('BTC-USDT-SWAP合约规格校验未通过');
  if(!prewarmOkxPerpetualTrades('BTC-USDT-SWAP',ctVal,ctMult))throw new Error('BTCUSDT预热启动失败');
  console.log('[OKX预热] 已启动BTCUSDT永续成交采集');
})().catch(error=>console.warn('[OKX预热] 启动失败，不影响服务：',error?.message||error));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,shutdown);
