import http from 'node:http';
import { fork } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MarketError, getCandles, getOlderHistory, getWorkbenchLiveQuote, getJournalMinutes, getSpotFlow, getBattleTape, searchInstruments, parseMarket, parseSearchMarket, parseInterval, normalizeSymbol, latestHistoryGap, resetMarketNetworkFailures } from './market-data.mjs';
import { createNetworkRouteMonitor } from './network-bootstrap.mjs';
import { createHistoryCache } from './history-cache.mjs';
import { createShortTermSignalLedger } from './short-term-signal-ledger.mjs';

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
  const signalMutation=req.method==='POST'&&req.url?.startsWith('/api/short-term-signals');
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
    if(url.pathname==='/api/short-term-signals'){
      if(req.method==='GET'||req.method==='HEAD'){
        const limit=Number(url.searchParams.get('limit')||'100');
        if(!Number.isInteger(limit)||limit<1||limit>1000)throw new MarketError('账本记录数量须为1至1000。',400);
        const status=url.searchParams.get('status')||undefined;
        const signals=signalLedger.list({limit,status}).map(signalPayload);
        return json(res,200,{asOf:Date.now(),signals,stats:signalLedger.stats(),rejectionStats:signalLedger.rejectionStats()});
      }
      if(req.method==='POST'){
        const body=await readJsonBody(req);
        try{
          const result=signalLedger.publish(body.signal,body.initialStatus||'waiting_entry',body.initialReason||'');
          return json(res,200,{...result,record:signalPayload(result.record)});
        }catch(error){
          if(body?.signal&&typeof body.signal==='object')signalLedger.recordRejection({signal:body.signal,httpStatus:422,reason:error instanceof Error?error.message:'信号校验失败。'});
          throw new MarketError(error instanceof Error?error.message:'信号校验失败。',422);
        }
      }
    }
    if(url.pathname==='/api/short-term-signal-rejections'&&req.method==='GET'){
      const limit=Number(url.searchParams.get('limit')||'100');
      if(!Number.isInteger(limit)||limit<1||limit>1000)throw new MarketError('拒绝记录数量须为1至1000。',400);
      return json(res,200,{rejections:signalLedger.listRejections({limit}),stats:signalLedger.rejectionStats()});
    }
    const signalAction=url.pathname.match(/^\\/api\\/short-term-signals\\/([^/]+)\\/(entry|settle|mark|advance)$/);
    if(signalAction&&req.method==='POST'){
      const id=decodeURIComponent(signalAction[1]);const body=await readJsonBody(req);let record;
      try{
        if(signalAction[2]==='entry')record=signalLedger.confirmEntry(id,{price:body.price,at:body.at||Date.now()});
        else if(signalAction[2]==='settle')record=signalLedger.settle(id,{result:body.result,price:body.price,at:body.at||Date.now(),reason:body.reason||''});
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
