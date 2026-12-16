import {mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname,join} from 'node:path';
import {createRequire} from 'node:module';

const maxAgeSeconds=7*24*60*60;
const defaultMaxRows=50000;
const cacheBase=process.platform==='win32'?(process.env.LOCALAPPDATA||join(homedir(),'AppData','Local')):
  process.platform==='darwin'?join(homedir(),'Library','Caches'):(process.env.XDG_CACHE_HOME||join(homedir(),'.cache'));
const defaultFilename=join(cacheBase,'TrendWorkbench','spot-flow-v1.sqlite');
const finite=(n)=>typeof n==='number'&&Number.isFinite(n);
const validSide=s=>s==='buy'||s==='sell';
function normalize(input,now){
  if(!input||typeof input!=='object'||Array.isArray(input))return null;
  const {symbol,source,asOf,flow,book,lastTrade}=input;
  if(typeof symbol!=='string'||!/^[A-Z0-9]{1,22}USDT$/.test(symbol)||!['Binance','OKX'].includes(source)||
    !finite(asOf)||asOf<=0||asOf>now+1.5||now-asOf>20)return null;
  if(!flow&&!book)return null;
  let cleanFlow=null,cleanBook=null,cleanTrade=null;
  if(flow){
    const windowEnd=Math.floor(asOf),windowStart=windowEnd-60;
    const validBuckets=Array.isArray(flow.buckets)&&flow.buckets.length===6&&flow.buckets.every((b,i)=>
      finite(b.start)&&b.start===windowStart+i*10&&finite(b.buy)&&finite(b.sell)&&b.buy>=0&&b.sell>=0);
    const bucketBuy=validBuckets?flow.buckets.reduce((sum,b)=>sum+b.buy,0):NaN;
    const bucketSell=validBuckets?flow.buckets.reduce((sum,b)=>sum+b.sell,0):NaN;
    const closeEnough=(a,b)=>Math.abs(a-b)<=Math.max(1,Math.abs(a),Math.abs(b))*1e-9;
    if(!finite(flow.buy)||!finite(flow.sell)||flow.buy<0||flow.sell<0||!finite(flow.buy+flow.sell)||flow.buy+flow.sell<=0||!Number.isSafeInteger(flow.count)||flow.count<1||flow.count>12000||
      !finite(flow.firstTime)||!finite(flow.lastTime)||flow.firstTime<windowStart||flow.firstTime>flow.lastTime||flow.lastTime>=windowEnd||
      !validBuckets||!closeEnough(bucketBuy,flow.buy)||!closeEnough(bucketSell,flow.sell)||
      !flow.largest||!finite(flow.largest.time)||flow.largest.time<flow.firstTime||flow.largest.time>flow.lastTime||!finite(flow.largest.price)||flow.largest.price<=0||!finite(flow.largest.amount)||flow.largest.amount<=0||!validSide(flow.largest.side))return null;
    cleanFlow={buy:flow.buy,sell:flow.sell,count:flow.count,firstTime:flow.firstTime,lastTime:flow.lastTime,windowSeconds:60,
      limited:flow.limited===true,buckets:flow.buckets.map(b=>({start:b.start,buy:b.buy,sell:b.sell})),
      largest:{time:flow.largest.time,price:flow.largest.price,amount:flow.largest.amount,side:flow.largest.side}};
  }
  if(book){
    if(!['bid','ask','bestBid','bestAsk','observedAt'].every(k=>finite(book[k]))||!Number.isSafeInteger(book.bids)||book.bids<1||!Number.isSafeInteger(book.asks)||book.asks<1||book.bandBps!==25||book.bid<0||book.ask<0||!finite(book.bid+book.ask)||book.bid+book.ask<=0||
      book.bestBid<=0||book.bestAsk<=book.bestBid||book.observedAt<=0||book.observedAt>asOf+1.5||now-book.observedAt>20)return null;
    cleanBook={bid:book.bid,ask:book.ask,bestBid:book.bestBid,bestAsk:book.bestAsk,bids:book.bids,asks:book.asks,bandBps:25,observedAt:book.observedAt,limited:book.limited===true};
  }
  if(lastTrade!==undefined&&lastTrade!==null){
    if(typeof lastTrade.id!=='string'||lastTrade.id.length>64||!finite(lastTrade.time)||lastTrade.time<=0||!finite(lastTrade.price)||
      lastTrade.time>asOf+1.5||lastTrade.price<=0)return null;
    cleanTrade={id:lastTrade.id,time:lastTrade.time,price:lastTrade.price};
  }
  return {symbol,source,asOf,flow:cleanFlow,book:cleanBook,lastTrade:cleanTrade};
}
export function createSpotFlowArchive({filename=defaultFilename,now=()=>Date.now()/1000,maxRows=defaultMaxRows}={}){
  if(!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>defaultMaxRows)throw new RangeError('maxRows must be an integer from 1 to 50000');
  let db,disabled=false;
  function connection(){
    if(db||disabled)return db;
    try{
      if(filename!==':memory:')mkdirSync(dirname(filename),{recursive:true,mode:0o700});
      const {DatabaseSync}=createRequire(import.meta.url)('node:sqlite');
      db=new DatabaseSync(filename);
      db.exec('PRAGMA busy_timeout=200; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; CREATE TABLE IF NOT EXISTS snapshots (id INTEGER PRIMARY KEY, symbol TEXT NOT NULL, source TEXT NOT NULL, as_of REAL NOT NULL, payload TEXT NOT NULL, UNIQUE(symbol,source,as_of)); CREATE INDEX IF NOT EXISTS snapshots_lookup ON snapshots(symbol,source,as_of DESC);');
      return db;
    }catch{disabled=true;try{db?.close();}catch{}db=undefined;return null;}
  }
  function append(input){
    const stamp=now(),row=normalize(input,stamp);
    if(!row)return {stored:false,reason:'invalid_or_stale'};
    const conn=connection();if(!conn)return {stored:false,reason:'storage_unavailable'};
    try{
      conn.prepare('INSERT OR IGNORE INTO snapshots(symbol,source,as_of,payload) VALUES(?,?,?,?)')
        .run(row.symbol,row.source,row.asOf,JSON.stringify(row));
      conn.prepare('DELETE FROM snapshots WHERE as_of<?').run(stamp-maxAgeSeconds);
      conn.prepare('DELETE FROM snapshots WHERE id IN (SELECT id FROM snapshots ORDER BY as_of DESC LIMIT -1 OFFSET ?)').run(maxRows);
      return {stored:true};
    }catch{return {stored:false,reason:'storage_error'};}
  }
  function read({symbol,source,before,limit=200}={}){
    if(typeof symbol!=='string'||!/^[A-Z0-9]{1,22}USDT$/.test(symbol)||!['Binance','OKX'].includes(source)||
      !Number.isInteger(limit)||limit<1||limit>500||!finite(before))return {rows:[],reason:'invalid_query'};
    const conn=connection();if(!conn)return {rows:[],reason:'storage_unavailable'};
    try{
      const rows=conn.prepare('SELECT payload FROM snapshots WHERE symbol=? AND source=? AND as_of<? AND as_of>=? ORDER BY as_of DESC LIMIT ?')
        .all(symbol,source,before,now()-maxAgeSeconds,limit).map(r=>JSON.parse(r.payload));
      return {rows:rows.reverse(),reason:rows.length?'ok':'no_history'};
    }catch{return {rows:[],reason:'storage_error'};}
  }
  return {append,read,close(){try{db?.close();}catch{}db=undefined;disabled=true;}};
}
