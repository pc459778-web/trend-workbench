import http from 'node:http';
import { fork } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MarketError, getCandles, getOlderHistory, getWorkbenchLiveQuote, getJournalMinutes, getSpotFlow, getBattleTape, searchInstruments, parseMarket, parseSearchMarket, parseInterval, normalizeSymbol, latestHistoryGap, resetMarketNetworkFailures } from './market-data.mjs';
import { createNetworkRouteMonitor } from './network-bootstrap.mjs';
import { createHistoryCache } from './history-cache.mjs';
import { candidateGeneratedAt, candidateInitialLedgerStatus, createShortTermSignalLedger } from './short-term-signal-ledger.mjs';
import { scanShortTermCandidates, analyzeShortTermEnergy } from './short-term-runtime.mjs';

// Market adapters perform no requests at module load. Configure the existing
// user network route before starting the listener or making any market request.
const checkNetworkRoute=createNetworkRouteMonitor({onRouteChange:resetMarketNetworkFailures});
await checkNetworkRoute();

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
const publicRoot=resolve(appRoot,'public');
// The packager replaces this literal. An old process must never read a new
// release identity from files that were replaced while it was running.
const buildId='unpackaged';
const portIndex=process.argv.indexOf('--port');
const requestedPort=portIndex<0?43137:Number(process.argv[portIndex+1]);
if(!Number.isInteger(requestedPort)||(requestedPort!==0&&requestedPort<1024)||requestedPort>65535)throw new Error('Invalid local port');
let port,origin;
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.ico':'image/x-icon','.png':'image/png','.json':'application/json; charset=utf-8','.wav':'audio/wav','.txt':'text/plain; charset=utf-8'};
const json=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
const windows=new Set();
const archive=createHistoryCache({getCandles,getOlderHistory,latestHistoryGap});
const signalLedger=createShortTermSignalLedger();
async function readJsonBody(req,maxBytes=1024*1024){
  const chunks=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>maxBytes)throw new MarketError('请求内容过大。',413);chunks.push(chunk);}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new MarketError('请求JSON格式无效。',400);}
}
function signalPayload(row){return {id:row.id,symbol:row.symbol,interval:row.interval,side:row.side,family:row.family,score:row.score,generated_at:row.generated_at,trigger_price:row.trigger_price,invalidation_price:row.invalidation_price,target_price:row.target_price,status:row.status,entry_price:row.entry_price,exit_price:row.exit_price,result_reason:row.result_reason,evidence:row.evidence,warnings:row.warnings};}
// Only the child knows the radar's data directory. The workbench receives a
// loopback port over IPC, never a secret, profile or provider response.
let radar;
function openRadar(){
  if(radar)return radar.ready;
  const env={TREND_RADAR_PARENT_ORIGIN:origin};
  for(const [key,value] of Object.entries(process.env)){
    if(/^(?:HOME|USERPROFILE|LOCALAPPDATA|SystemRoot|PATH|TEMP|TMP|TMPDIR|LANG|TZ|HTTPS?_PROXY|ALL_PROXY|NO_PROXY|NODE_USE_ENV_PROXY)$/i.test(key))env[key]=value;
  }
  const child=fork(resolve(appRoot,'meme-radar/src/main.mjs'),[],{
    cwd:appRoot,env,execArgv:[],windowsHide:true,stdio:['ignore','ignore','ignore','ipc']
  });
  const ready=new Promise((accept,reject)=>{
    const failed=()=>{
      clearTimeout(timer);
      if(radar?.child===child)radar=undefined;
      reject(new Error('Meme 雷达启动失败，请重试。'));
    };
    const timer=setTimeout(()=>{failed();child.kill();},15000);
    child.once('exit',failed);
    child.once('error',failed);
    child.once('message',message=>{
      if(!Number.isInteger(message?.port)||message.port<1024||message.port>65535){
        failed();child.kill();return;
      }
      clearTimeout(timer);
      accept({origin:'http://127.0.0.1:'+message.port});
    });
  });
  radar={child,ready};
  return ready;
}
let exitTimer;
function shutdown(){
  try{signalLedger.close();}catch{}
  if(radar?.child.connected)radar.child.disconnect();
  console.log('No workbench windows remain. Stopping local service.');
  for(const window of windows)window.end();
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
  const signalMutation=req.method==='POST'&&(req.url?.startsWith('/api/short-term-signals')||req.url?.startsWith('/api/short-term-signal-rejections')||req.url?.startsWith('/api/short-term-scan'));
  if(req.method!=='GET'&&req.method!=='HEAD'&&!signalMutation)return json(res,405,{error:'Read-only endpoint'});
  if(signalMutation&&(req.headers['content-type']||'').split(';')[0].trim().toLowerCase()!=='application/json')return json(res,415,{error:'仅接受 application/json。'});
  if(signalMutation&&req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin')return json(res,403,{error:'仅允许工作台同源请求。'});
  try{
    const url=new URL(req.url||'/',origin);
    if(url.pathname==='/health')return json(res,200,{app:'trend-workbench',version:'VERSION_FROM_PACKAGE',buildId,pid:process.pid,activeWindows:windows.size,autoExit:true});
    if(url.pathname==='/session'){
      if(req.method!=='GET')return json(res,405,{error:'GET required'});
      clearTimeout(exitTimer);
      windows.add(res);
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive','X-Accel-Buffering':'no'});
      res.write('event: connected\ndata: local-workbench\n\n');
      const heartbeat=setInterval(()=>res.write(': keepalive\n\n'),15000);
      res.on('close',()=>{clearInterval(heartbeat);windows.delete(res);if(!windows.size)scheduleExit(5000);});
      return;
    }
    if(url.pathname==='/api/short-term-scan'&&req.method==='POST'){
      const body=await readJsonBody(req,8192);
      const symbol=typeof body?.symbol==='string'?body.symbol.trim().toUpperCase():'';
      const interval=body?.interval;
      if(!/^[A-Z0-9]{2,26}USDT$/.test(symbol)||!['5m','15m'].includes(interval))
        throw new MarketError('短线扫描仅支持有效USDT交易对及5m/15m周期。',400);
      // Use linear USDT perpetuals, never spot candles, for the derivatives signal ledger.
      // Load timeframes sequentially so the adapter's preferred verified venue is
      // established by the primary interval before requesting higher timeframes.
      const marketData=await marketRequest(()=>getCandles('perp',symbol,interval,220));
      const oneHour=await marketRequest(()=>getCandles('perp',symbol,'1h',120));
      const fourHour=await marketRequest(()=>getCandles('perp',symbol,'4h',120));
      if(!marketData.source||oneHour.source!==marketData.source||fourHour.source!==marketData.source)
        throw new MarketError('短线扫描的主周期、1小时和4小时永续行情来源不一致；本次扫描已中止，未写入信号。',503);
      // The current perp adapter supplies OHLCV only. Do not fabricate trade flow
      // or open-interest samples; until both are genuinely sourced and aligned,
      // every non-filtered candidate remains observation-only.
      const energy=analyzeShortTermEnergy({candles:marketData.candles,openInterest:[],alignmentToleranceSeconds:30});
      const energyComplete=energy.status==='ready'&&energy.takerImbalance!==null&&energy.oiAligned;
      const candidates=scanShortTermCandidates({symbol,interval,candles:marketData.candles,higher:[{interval:'1h',candles:oneHour.candles},{interval:'4h',candles:fourHour.candles}],energy:energy.status==='ready'?energy:undefined,derivativeVenue:marketData.instrument.exchange,minRiskReward:2});
      let inserted=0,duplicates=0,promoted=0,filtered=0,expired=0;const rejected=[];
      for(const candidate of candidates){
        try{
          const nowSeconds=Date.now()/1000,staleAfter=interval==='5m'?600:1800;
          const computedStatus=candidateInitialLedgerStatus({candidateStatus:candidate.status,entryStatus:candidate.entryStatus,ageSeconds:Math.max(0,nowSeconds-candidate.asOf),staleAfter});
          const initialStatus=computedStatus==='filtered'||computedStatus==='expired'?computedStatus:energyComplete?computedStatus:'observe';
          const evidenceWarnings=[...(energy.warnings??[]),'当前永续适配器仅提供OHLCV，尚未接入交易所主动买卖量与时间对齐OI。'];
          const result=signalLedger.publish({id:candidate.id,symbol:candidate.symbol,interval:candidate.interval,side:candidate.side,family:candidate.family,score:candidate.score,generatedAt:candidateGeneratedAt(candidate.asOf),triggerPrice:candidate.triggerPrice,invalidationPrice:candidate.invalidationPrice,targetPrice:candidate.targetPrice,evidence:{source:'v3-perp-short-term-scan',market:'perp',contractSymbol:marketData.instrument.symbol,derivativeVenue:marketData.instrument.exchange,asOf:candidate.asOf,candidateStatus:candidate.status,entryStatus:candidate.entryStatus,score:candidate.score,coveragePct:candidate.coveragePct,riskReward:candidate.riskReward,reasons:candidate.reasons.slice(0,8),nearestSupport:candidate.nearestSupport??null,nearestResistance:candidate.nearestResistance??null,roomToOpposingZoneR:candidate.roomToOpposingZoneR??null,energyStatus:energy.status,energyScore:energy.score,energyCoveragePct:energy.coveragePct,takerImbalance:energy.takerImbalance,oiChangePct:energy.oiChangePct,oiAligned:energy.oiAligned,energyWarnings:evidenceWarnings,marketSource:marketData.source,higherTimeframeSources:{'1h':oneHour.source,'4h':fourHour.source}},warnings:[...candidate.warnings,...evidenceWarnings,'候选尚不具备完整永续能量证据，不作为正式入场信号。']},initialStatus,initialStatus==='filtered'?'策略筛选规则将该候选标记为过滤。':initialStatus==='expired'?'候选超过观察窗口。':'当前缺少完整永续能量证据，仅记录观察。');
          if(result.inserted){inserted++;if(initialStatus==='filtered')filtered++;if(initialStatus==='expired')expired++;}else{duplicates++;if(result.promoted)promoted++;}
        }catch(error){const reason=error instanceof Error?error.message:'候选记录无效。';rejected.push({id:candidate.id,reason});signalLedger.recordRejection({signal:candidate,httpStatus:422,reason});}
      }
      const closed=marketData.candles.filter(bar=>bar.closed===true).slice(-30);
      const advanced=signalLedger.advanceAll(symbol,interval,closed,{source:'v3-perp-short-term-scan'});
      return json(res,202,{symbol,interval,market:'perp',contractSymbol:marketData.instrument.symbol,derivativeVenue:marketData.instrument.exchange,asOf:Date.now(),source:marketData.source,energy:{status:energy.status,score:energy.score,coveragePct:energy.coveragePct,takerImbalance:energy.takerImbalance,oiChangePct:energy.oiChangePct,oiAligned:energy.oiAligned,warnings:energy.warnings??[]},candidateCount:candidates.length,inserted,duplicates,promoted,filtered,expired,rejected,advanced:advanced.map(row=>({id:row.id,status:row.status})),stats:signalLedger.stats(),warnings:[...marketData.warnings,...(!energyComplete?['永续K线目前仅提供OHLCV；主动买卖量和时间对齐OI尚未接入，候选仅记录为观察。']:[])]});
    }
    if(url.pathname==='/api/short-term-signals'){
      if(req.method==='GET'||req.method==='HEAD'){
        const limit=Number(url.searchParams.get('limit')||'100');
        if(!Number.isInteger(limit)||limit<1||limit>1000)throw new MarketError('账本记录数量须为1至1000。',400);
        const status=url.searchParams.get('status')||undefined;
        const signals=signalLedger.list({limit,status}).map(signalPayload);
        return json(res,200,{asOf:Date.now(),signals,stats:signalLedger.stats(),rejectionStats:signalLedger.rejectionStats()});
      }
      if(req.method==='POST'){
        const body=await readJsonBody(req,65536);
        if(Array.isArray(body?.candidates)){
          if(body.candidates.length>12)throw new MarketError('单次最多接收12个候选。',400);
          const symbol=typeof body.symbol==='string'?body.symbol.trim().toUpperCase():'';
          const interval=body.interval;
          if(!/^[A-Z0-9]{2,26}USDT$/.test(symbol)||!['5m','15m'].includes(interval))
            throw new MarketError('信号采集标的或周期无效。',400);
          if(!Array.isArray(body.candles)||body.candles.length>30)
            throw new MarketError('信号推进必须包含最多30根已收盘K线。',400);
          let priorTime=0;
          for(const bar of body.candles){
            if(!bar||bar.closed!==true||![bar.time,bar.open,bar.high,bar.low,bar.close].every(value=>Number.isFinite(value)&&value>0)||
              bar.high<Math.max(bar.open,bar.close,bar.low)||bar.low>Math.min(bar.open,bar.close,bar.high)||bar.time<=priorTime)
              throw new MarketError('信号推进K线格式无效或未按时间升序排列。',400);
            priorTime=bar.time;
          }
          let inserted=0,duplicates=0,promoted=0,filtered=0,expired=0;const rejected=[];
          for(const candidate of body.candidates){
            try{
              if(!candidate||typeof candidate!=='object'||Array.isArray(candidate))throw new TypeError('候选格式无效。');
              if(!['momentum-burst','trend-pullback','breakout-retest'].includes(candidate.family))throw new TypeError('候选策略类型无效。');
              if(!['watch','filtered'].includes(candidate.status))throw new TypeError('候选筛选状态无效。');
              if(!['observe','waiting','ready'].includes(candidate.entryStatus))throw new TypeError('候选入场准备状态无效。');
              if(typeof candidate.symbol!=='string'||candidate.symbol!==symbol||candidate.interval!==interval)throw new TypeError('候选标的或周期与行情快照不一致。');
              if(!Number.isFinite(candidate.score)||candidate.score<0||candidate.score>100||!Number.isFinite(candidate.coveragePct)||candidate.coveragePct<0||candidate.coveragePct>100||!Number.isFinite(candidate.riskReward)||candidate.riskReward<=0)throw new TypeError('候选评分、覆盖度或风险回报无效。');
              const asOf=Number(candidate.asOf),nowSeconds=Date.now()/1000;
              if(!Number.isFinite(asOf)||asOf<=0||asOf>nowSeconds+30)throw new TypeError('候选行情时间无效。');
              const staleAfter=interval==='5m'?600:1800;
              const initialStatus=candidateInitialLedgerStatus({candidateStatus:candidate.status,entryStatus:candidate.entryStatus,ageSeconds:Math.max(0,nowSeconds-asOf),staleAfter});
              const result=signalLedger.publish({id:candidate.id,symbol:candidate.symbol,interval:candidate.interval,side:candidate.side,family:candidate.family,score:candidate.score,generatedAt:candidateGeneratedAt(asOf),triggerPrice:candidate.triggerPrice,invalidationPrice:candidate.invalidationPrice,targetPrice:candidate.targetPrice,evidence:{source:'watch-monitor',asOf,candidateStatus:candidate.status,entryStatus:candidate.entryStatus,score:candidate.score,coveragePct:candidate.coveragePct,riskReward:candidate.riskReward,reasons:Array.isArray(candidate.reasons)?candidate.reasons.slice(0,8):[],nearestSupport:candidate.nearestSupport??null,nearestResistance:candidate.nearestResistance??null,roomToOpposingZoneR:candidate.roomToOpposingZoneR??null,takerImbalance:candidate.takerImbalance??null,oiChangePct:candidate.oiChangePct??null,fundingRate:candidate.fundingRate??null,derivativeVenue:candidate.derivativeVenue??null},warnings:Array.isArray(candidate.warnings)?candidate.warnings.slice(0,12):[]},initialStatus,initialStatus==='filtered'?'策略筛选规则将该候选标记为过滤。':initialStatus==='expired'?'候选首次写入账本时已超过观察窗口。':initialStatus==='observe'?'确认条件尚未全部满足，仅记录观察。':'');
              if(result.inserted){inserted++;if(initialStatus==='filtered')filtered++;if(initialStatus==='expired')expired++;}else{duplicates++;if(result.promoted)promoted++;}
            }catch(error){
              const reason=error instanceof Error?error.message:'候选记录无效。';
              rejected.push({id:typeof candidate?.id==='string'?candidate.id.slice(0,120):null,reason});
              if(candidate&&typeof candidate==='object')signalLedger.recordRejection({signal:candidate,httpStatus:422,reason});
            }
          }
          const advanced=signalLedger.advanceAll(symbol,interval,body.candles,{source:'watch-monitor'});
          return json(res,202,{asOf:Date.now(),accepted:inserted+duplicates,inserted,duplicates,promoted,filtered,expired,rejected,advanced:advanced.map(record=>({id:record.id,status:record.status,entryPrice:record.entry_price,exitPrice:record.exit_price})),stats:signalLedger.stats()});
        }
        try{
          const result=signalLedger.publish(body?.signal,body?.initialStatus||'waiting_entry',body?.initialReason||'');
          return json(res,200,{...result,record:signalPayload(result.record)});
        }catch(error){
          if(body?.signal&&typeof body.signal==='object')signalLedger.recordRejection({signal:body.signal,httpStatus:422,reason:error instanceof Error?error.message:'信号校验失败。'});
          throw new MarketError(error instanceof Error?error.message:'信号校验失败。',422);
        }
      }
    }
    if(url.pathname==='/api/short-term-signal-rejections'&&req.method==='POST'){
      const body=await readJsonBody(req,8192);
      if(!body||typeof body!=='object'||!body.signal||typeof body.signal!=='object'||!Number.isInteger(body.httpStatus)||typeof body.reason!=='string')
        throw new MarketError('拒绝审计记录格式无效。',400);
      const rejection=signalLedger.recordRejection({signal:body.signal,httpStatus:body.httpStatus,reason:body.reason});
      return json(res,201,{saved:true,rejection,stats:signalLedger.rejectionStats()});
    }
    if(url.pathname==='/api/short-term-signal-rejections'&&req.method==='GET'){
      const limit=Number(url.searchParams.get('limit')||'100');
      if(!Number.isInteger(limit)||limit<1||limit>1000)throw new MarketError('拒绝记录数量须为1至1000。',400);
      return json(res,200,{rejections:signalLedger.listRejections({limit}),stats:signalLedger.rejectionStats()});
    }
    const signalAction=url.pathname.match(/^\/api\/short-term-signals\/([^/]+)\/(entry|settle|settlement|mark|ambiguous|unentered|advance)$/);
    if(signalAction&&req.method==='POST'){
      const id=decodeURIComponent(signalAction[1]);const body=await readJsonBody(req);let record;
      try{
        if(signalAction[2]==='entry')record=signalLedger.confirmEntry(id,{price:body.price,at:body.at||Date.now()});
        else if(signalAction[2]==='settle'||signalAction[2]==='settlement')record=signalLedger.settle(id,{result:body.result,price:body.price,at:body.at||Date.now(),reason:body.reason||''});
        else if(signalAction[2]==='ambiguous')record=signalLedger.markAmbiguous(id,{at:body.at||Date.now(),reason:body.reason||''});
        else if(signalAction[2]==='unentered')record=signalLedger.markUnentered(id,body.status,body.reason||'');
        else if(signalAction[2]==='mark'){
          if(body.status==='ambiguous')record=signalLedger.markAmbiguous(id,{at:body.at||Date.now(),reason:body.reason||''});
          else if(['expired','untriggered','data_gap'].includes(body.status))record=signalLedger.markUnentered(id,body.status,body.reason||'');
          else throw new MarketError('不支持的信号结束状态。',400);
        }else{
          if(!Array.isArray(body.candles))throw new MarketError('推进信号需要K线数组。',400);
          record=signalLedger.advance(id,body.candles);
        }
      }catch(error){if(error instanceof MarketError)throw error;throw new MarketError(error instanceof Error?error.message:'信号状态更新失败。',422);}
      return json(res,200,{record:signalPayload(record)});
    }
    if(url.pathname==='/api/meme-radar'){
      if(req.method!=='GET'||!windows.size||req.headers.host!=='127.0.0.1:'+port||
        (req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin')){
        return json(res,403,{error:'请在工作台内打开 Meme 雷达。'});
      }
      return json(res,200,await openRadar());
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
  scheduleExit(90000);
});
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,shutdown);
