import type {Candle,Interval} from './market-types';
import type {QuoteOhlcv,SourceQuote} from './quote-overlay.ts';
import {cnFutureAdjustment,cnFutureSource,readSinaFutureBars} from './asian-futures-data.ts';
import {asianFutureFourHourSlots,asianFutureSessionOpen,asianFutureTradeDate} from './asian-futures-time.ts';
import {asianFutureQuoteBounds} from './asian-futures-quote-time.ts';
import {equitySessionOn} from './equity-calendar.ts';

const products={
  AU0:{name:'黄金',venue:'SHFE',exchange:'沪'},AG0:{name:'白银',venue:'SHFE',exchange:'沪'},
  SC0:{name:'上海原油',venue:'INE',exchange:'沪'},
  CU0:{name:'铜',venue:'SHFE',exchange:'沪'},RB0:{name:'螺纹钢',venue:'SHFE',exchange:'沪'},
  I0:{name:'铁矿石',venue:'DCE',exchange:'连'},M0:{name:'豆粕',venue:'DCE',exchange:'连'},
  IF0:{name:'沪深300指数期货',venue:'CFFEX',exchange:''},
} as const;
type Symbol=keyof typeof products;
type Options={interval:Interval;source:string;adjustment:string;nowMs?:number;fetcher?:typeof fetch};
type Result={status:'closed'|'stale'|'unverified'|'unavailable'}|{status:'quote';quote:SourceQuote};
const provider='sina-futures';
const priceBasis='sina-continuous-native';
const day=86400;

function readSnapshot(body:string,symbol:Symbol) {
  const match=/^\s*var hq_str_nf_([A-Z0-9]+)="([^"]*)";\s*$/.exec(body);
  if(!match||match[1]!==symbol)return null;
  const fields=match[2].split(','),index=symbol==='IF0',product=products[symbol];
  const name=index?fields.at(-1):fields[0];
  if(name!==product.name+'连续'||(!index&&(fields[15]!==product.exchange||fields[16]!==product.name)))return null;
  const date=index?fields[36]:fields[17],rawTime=index?fields[37]:fields[1];
  const clock=index?rawTime:rawTime?.replace(/^(\d\d)(\d\d)(\d\d)$/,'$1:$2:$3');
  if(!/^\d{4}-\d\d-\d\d$/.test(date)||!/^\d\d:\d\d:\d\d$/.test(clock))return null;
  const time=Date.parse(date+'T'+clock+'+08:00')/1000;
  if(!Number.isSafeInteger(time)||new Date((time+28800)*1000).toISOString().slice(0,10)!==date)return null;
  // The index and commodity snapshots have different native field layouts.
  const keys=index?[0,1,2,3,4]:[2,3,4,8,14];
  const raw=keys.map(k=>fields[k]);
  if(raw.some(v=>!v?.trim()))return null;
  const [open,high,low,close,volume]=raw.map(Number);
  if(![open,high,low,close].every(Number.isFinite)||low<=0||low>Math.min(open,close)||high<Math.max(open,close)
    ||!Number.isSafeInteger(volume)||volume<=0)return null;
  return {time,prices:{open,high,low,close,volume}};
}

function combine(bars:QuoteOhlcv[]):QuoteOhlcv {
  return {open:bars[0].open,high:Math.max(...bars.map(b=>b.high)),low:Math.min(...bars.map(b=>b.low)),
    close:bars.at(-1)!.close,volume:bars.reduce((sum,b)=>sum+b.volume,0)};
}

// Previous completed days are constant within this trade date. The current
// day's OHLCV always comes from the timestamped continuous-contract quote.
const priorDays=new Map<Symbol,{date:string;readAt:number;rows:Candle[]}>();
async function calendarPrices(symbol:Symbol,start:number,dayStamp:number,time:number,today:QuoteOhlcv,fetcher:typeof fetch) {
  const date=asianFutureTradeDate('cnf',symbol,time);
  const entry=fetcher===fetch?priorDays.get(symbol):undefined;
  const cached=entry?.date===date&&time-entry.readAt<900?entry.rows:undefined;
  const rows=cached??await readSinaFutureBars(symbol,'1d',time,fetcher,40);
  const byDate=new Map(rows.filter(b=>b.closed).map(b=>[b.time,b]));
  const selected:QuoteOhlcv[]=[];
  for(let t=start;t<dayStamp;t+=day){
    const label=new Date((t+28800)*1000).toISOString().slice(0,10);
    const state=equitySessionOn('cn',label).status;
    if(state==='closed')continue;
    const bar=byDate.get(t);
    if(state!=='open'||!bar)return;
    selected.push(bar);
  }
  if(fetcher===fetch&&!cached)priorDays.set(symbol,{date,readAt:time,rows});
  return combine([...selected,today]);
}

async function nativePrices(symbol:Symbol,interval:Interval,tradeTime:number,today:QuoteOhlcv,fetcher:typeof fetch,now:()=>number) {
  const intraday=interval!=='1d'&&interval!=='1w'&&interval!=='1M';
  // The quote and native K-line endpoints are independently sampled. Only
  // the quote supplies a last-trade timestamp. Keep both original closes.
  const time=intraday?now():tradeTime;
  const bounds=asianFutureQuoteBounds('cnf',symbol,interval,time);
  if(!bounds)return;
  let prices:QuoteOhlcv|undefined;
  if(interval==='1d')prices=today;
  else if(interval==='1w'||interval==='1M'){
    const daily=asianFutureQuoteBounds('cnf',symbol,'1d',time)!;
    prices=await calendarPrices(symbol,bounds.stamp,daily.stamp,time,today,fetcher);
  }else if(interval==='4h'){
    const slot=asianFutureFourHourSlots('cnf',symbol,asianFutureTradeDate('cnf',symbol,time)).find(s=>s.end===bounds.end);
    const current=asianFutureQuoteBounds('cnf',symbol,'15m',time);
    if(!slot||!current)return;
    const rows=await readSinaFutureBars(symbol,'15m',time,fetcher,20);
    const byTime=new Map(rows.map(b=>[b.time,b]));
    const needed=slot.children.filter(t=>t<=current.end),available=needed.flatMap(t=>byTime.get(t)??[]);
    if(!available.length||available.length!==needed.length)return;
    prices=combine(available);
  }else{
    const rows=await readSinaFutureBars(symbol,interval,time,fetcher,3);
    prices=rows.find(b=>b.time===bounds.end);
  }
  if(!prices||!Number.isSafeInteger(prices.volume)||prices.volume<=0)return;
  const observedAt=now();
  if(intraday){
    // A response straddling a bucket change might still describe the old
    // bucket. For 4h the current native 15-minute child must also match.
    const sourceInterval=interval==='4h'?'15m':interval;
    const initial=asianFutureQuoteBounds('cnf',symbol,sourceInterval,time);
    const received=asianFutureQuoteBounds('cnf',symbol,sourceInterval,observedAt);
    if(!initial||!received||received.stamp!==initial.stamp)return;
  }else if(prices.close!==today.close)return;
  const {open,high,low,close,volume}=prices;
  return {interval,start:bounds.start,end:bounds.end,provider,priceBasis,open,high,low,close,volume,...(intraday&&{observedAt})};
}

export async function getChinaFuturesQuote(symbol:string,options:Options):Promise<Result> {
  if(!Object.hasOwn(products,symbol)||options.source!==cnFutureSource||options.adjustment!==cnFutureAdjustment)return {status:'unverified'};
  const canonical=symbol as Symbol,fetcher=options.fetcher??fetch;
  const now=()=>Math.floor((options.nowMs??Date.now())/1000);
  const session=asianFutureSessionOpen('cnf',symbol,now());
  if(session!==true)return {status:session===false?'closed':'unverified'};
  try{
    const response=await fetcher('https://hq.sinajs.cn/list=nf_'+symbol,{cache:'no-store',signal:AbortSignal.timeout(4500),
      headers:{Referer:'https://finance.sina.com.cn/','User-Agent':'Mozilla/5.0',Accept:'text/plain,*/*'}});
    if(!response.ok)return {status:'unavailable'};
    const encoding=/charset\s*=\s*utf-8/i.test(response.headers.get('content-type')??'')?'utf-8':'gb18030';
    const raw=readSnapshot(new TextDecoder(encoding).decode(await response.arrayBuffer()),canonical);
    if(!raw||raw.time>now()+2||asianFutureSessionOpen('cnf',symbol,raw.time)!==true)return {status:'unverified'};
    if(now()-raw.time>60)return {status:'stale'};
    const bar=await nativePrices(canonical,options.interval,raw.time,raw.prices,fetcher,now).catch(()=>undefined);
    const finished=now(),open=asianFutureSessionOpen('cnf',symbol,finished);
    if(open!==true)return {status:open===false?'closed':'unverified'};
    if(finished-raw.time>60)return {status:'stale'};
    return {status:'quote',quote:{market:'cnf',symbol,currency:'CNY',venue:products[canonical].venue,provider,quality:'observed',
      time:raw.time,price:raw.prices.close,...(bar&&{bar})}};
  }catch{return {status:'unavailable'};}
}
