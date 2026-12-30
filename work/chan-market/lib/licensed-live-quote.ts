import type { Interval } from './market-types';
import type { QuoteOhlcv, SourceQuote } from './quote-overlay.ts';
import { quotePeriodBounds } from './quote-overlay.ts';
import { commodityClock,commodityTradeDate } from './commodity-session.ts';
import { equityExchangeClock, equitySessionOn } from './equity-calendar.ts';
import { matchesFutureContract, yahooFutureContract } from './future-contract.ts';
import { US_FUTURES_INSTRUMENTS } from './us-futures-catalog.ts';

type Market = 'us'|'commodity'|'usf';
type Status = 'unconfigured'|'unavailable'|'delayed'|'stale'|'unverified'|'denied';
type Quote = SourceQuote & {quality:'observed'|'realtime'};
type Result = {status:Status}|{status:'quote';quote:Quote};
type Fields = Record<string,unknown>;
type Options = {fetcher?:typeof fetch;nowMs?:number;contract?:string;env?:Record<string,string|undefined>};
type Timed = QuoteOhlcv & {time:number};
type Bounds = {start:number;end:number};
const object=(value:unknown):Fields=>value && typeof value==='object' && !Array.isArray(value)?value as Fields:{};
const rows=(value:unknown):unknown[]=>Array.isArray(value)?value:[];
const finite=(v:unknown):v is number=>typeof v==='number' && Number.isFinite(v);
const calendar=(interval:Interval)=>interval==='1d'||interval==='1w'||interval==='1M';
const sec=(t:unknown)=> typeof t==='string' && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(t)?Math.floor(Date.parse(t)/1000):NaN;
const tradeDate=(market:Market,t:number)=>market==='us'?equityExchangeClock('us',t).date:commodityTradeDate(t);
const futureVenues={
  COMEX:['COMEX','XCEC','CMX'],
  NYMEX:['NYMEX','XNYM','NYM'],
  CME:['CME','XCME'],
} as const;

function readPrices(r:Fields,signed:boolean):QuoteOhlcv|undefined {
  const {open,high,low,close,volume}=r;
  if(!finite(open)||!finite(high)||!finite(low)||!finite(close)||!finite(volume)||!Number.isSafeInteger(volume)
    ||volume<=0||(!signed&&low<=0)||low>Math.min(open,close)||high<Math.max(open,close))return;
  return {open,high,low,close,volume};
}

function fold(bars:QuoteOhlcv[]):QuoteOhlcv {
  return {open:bars[0].open,high:Math.max(...bars.map(b=>b.high)),low:Math.min(...bars.map(b=>b.low)),
    close:bars[bars.length-1].close,volume:bars.reduce((n,b)=>n+b.volume,0)};
}

// Use complete source minute bars from the selected bucket; a last trade alone
// cannot reconstruct the candle's earlier high, low, open or volume.
function fromMinutes(bars:Timed[],bounds:Bounds,time:number) {
  const last=time-time%60;
  const selected=bars.filter(b=>b.time>=bounds.start && b.time<=last).sort((a,b)=>a.time-b.time);
  if(selected.length!==(last-bounds.start)/60+1||selected.some((b,i)=>b.time!==bounds.start+i*60))return;
  return fold(selected);
}

function fromDays(days:Map<string,QuoteOhlcv>,market:Market,bounds:Bounds,time:number,price:number) {
  const first=tradeDate(market,bounds.start), last=tradeDate(market,time);
  const ordered:QuoteOhlcv[]=[];
  for(let d=Date.parse(first+'T00:00:00Z');d<=Date.parse(last+'T00:00:00Z');d+=86400000){
    const date=new Date(d), key=date.toISOString().slice(0,10);
    if(market==='us'){
      const session=equitySessionOn('us',key);
      if(session.status==='unknown')return;
      if(session.status==='closed')continue;
    }else if(date.getUTCDay()===0||date.getUTCDay()===6)continue;
    const bar=days.get(key);
    if(!bar)return; // Holidays without a source bar are not fabricated.
    ordered.push(bar);
  }
  return ordered.length && ordered.at(-1)?.close===price?fold(ordered):undefined;
}

class SourceFailure extends Error {
  status:Status;
  constructor(status:Status){super(status);this.status=status;}
}

async function json(fetcher:typeof fetch,url:URL,init:RequestInit={}):Promise<Fields> {
  const r=await fetcher(url.toString(),{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(3500),...init});
  if(!r.ok)throw new SourceFailure(r.status===401||r.status===403?'denied':'unavailable');
  return object(await r.json());
}

function confirm(market:Market,time:unknown,price:unknown,nowMs:number,signed:boolean){
  if(!finite(time)||!Number.isSafeInteger(time)||!finite(price)||(!signed&&price<=0))throw new SourceFailure('unverified');
  if(time>nowMs/1000+2||time<nowMs/1000-60||!quotePeriodBounds(market,'1d',time)
    ||!quotePeriodBounds(market,'1d',Math.floor(nowMs/1000)))throw new SourceFailure('stale');
  return {time,price};
}

async function yahooChart(fetcher:typeof fetch,symbol:string,unit:'1m'|'1d',range:string) {
  const url=new URL('https://query1.finance.yahoo.com/v8/finance/chart/'+encodeURIComponent(symbol));
  url.search=new URLSearchParams({interval:unit,range,includePrePost:'false'}).toString();
  const body=await json(fetcher,url,{headers:{'User-Agent':'Mozilla/5.0',Accept:'application/json'}});
  const chart=object(body.chart);
  if(chart.error)throw new SourceFailure('unavailable');
  return object(rows(chart.result)[0]);
}

async function yahooStock(symbol:string,interval:Interval,fetcher:typeof fetch,now:()=>number):Promise<Quote>{
  const name=symbol.replace('.','-'), daily=calendar(interval), unit=daily?'1d':'1m';
  const chart=await yahooChart(fetcher,name,unit,daily?'3mo':'1d'), m=object(chart.meta);
  const instrumentType=String(m.instrumentType);
  if(m.symbol!==name||!(symbol.startsWith('^')?instrumentType==='INDEX':['EQUITY','ETF'].includes(instrumentType))||m.currency!=='USD'||
    m.exchangeTimezoneName!=='America/New_York'||m.dataGranularity!==unit)throw new SourceFailure('unverified');
  if(finite(m.exchangeDataDelayedBy)&&m.exchangeDataDelayedBy>0)throw new SourceFailure('delayed');
  const {time,price}=confirm('us',m.regularMarketTime,m.regularMarketPrice,now(),false);
  const quote:Quote={market:'us',symbol,currency:'USD',time,price,venue:'Yahoo Finance',provider:'yahoo',quality:'observed'};
  const bounds=quotePeriodBounds('us',interval,time);
  if(!bounds)return quote;
  const series=object(rows(object(chart.indicators).quote)[0]), timestamps=rows(chart.timestamp);
  const bars:Timed[]=[],days=new Map<string,QuoteOhlcv>();
  for(let i=0;i<timestamps.length;i++){
    const t=timestamps[i];
    if(!finite(t)||!Number.isSafeInteger(t)||t>time||(!daily&&t%60!==0))continue;
    const bar=readPrices(Object.fromEntries(['open','high','low','close','volume'].map(k=>[k,rows(series[k])[i]])),false);
    if(!bar)continue;
    if(daily)days.set(tradeDate('us',t),bar);
    else bars.push({...bar,time:t});
  }
  const native=daily?fromDays(days,'us',bounds,time,price):fromMinutes(bars,bounds,time);
  if(native?.close===price)quote.bar={...native,...bounds,interval};
  const sessionBar=days.get(tradeDate('us',time));
  if(sessionBar?.close===price)quote.sessionBar=sessionBar;
  return quote;
}

const tencentIndices:Record<string,string>={'^GSPC':'.INX','^DJI':'.DJI','^IXIC':'.IXIC','^NDX':'.NDX'};

async function tencentStock(symbol:string,fetcher:typeof fetch,now:()=>number):Promise<Quote>{
  const index=tencentIndices[symbol],ticker=index??symbol.replace('-','.');
  const response=await fetcher('https://qt.gtimg.cn/q=us'+encodeURIComponent(ticker),{
    cache:'no-store',signal:AbortSignal.timeout(3000),
  });
  if(!response.ok)throw new SourceFailure('unavailable');
  const text=new TextDecoder('gb18030').decode(await response.arrayBuffer());
  const match=/^\s*v_us([A-Z0-9.]+)="([^"]+)";?\s*$/.exec(text);
  const fields=match?.[2].split('~');
  if(match?.[1]!==ticker||!fields||fields[0]!=='200'||fields[35]!=='USD')throw new SourceFailure('unverified');
  const listingMatches=index?fields[2]===index:['OQ','N','AM'].some(exchange=>fields[2]===ticker+'.'+exchange);
  if(!listingMatches)throw new SourceFailure('unverified');
  const stamp=/^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(fields[30]??'');
  if(!stamp||+stamp[2]>23||+stamp[3]>59||+stamp[4]>59)throw new SourceFailure('unverified');
  // Compare to the current exchange date and clock to resolve New York's DST offset.
  const nowMs=now(),current=Math.floor(nowMs/1000),clock=equityExchangeClock('us',current);
  if(stamp[1]!==clock.date)throw new SourceFailure('stale');
  const time=current-current%60+(+stamp[2]*60+(+stamp[3])-clock.minute)*60+(+stamp[4]);
  const quote=confirm('us',time,Number(fields[3]),nowMs,false);
  return {market:'us',symbol,currency:'USD',venue:'Tencent',provider:'tencent',quality:'observed',...quote};
}

async function publicStock(symbol:string,interval:Interval,fetcher:typeof fetch,now:()=>number):Promise<Quote>{
  const hasBackup=!symbol.startsWith('^')||Object.hasOwn(tencentIndices,symbol);
  let primary:Quote|undefined,primaryError:unknown;
  try{
    primary=await yahooStock(symbol,interval,fetcher,now);
    if(!hasBackup||now()/1000-primary.time<=8)return primary;
  }catch(error){
    if(!hasBackup)throw error;
    primaryError=error;
  }
  try{
    const backup=await tencentStock(symbol,fetcher,now);
    if(!primary||backup.time>primary.time)return backup;
  }catch(error){
    if(!primary)throw primaryError??error;
  }
  if(!primary)throw new SourceFailure('unavailable');
  confirm('us',primary.time,primary.price,now(),false);
  return primary;
}

async function barchart(fetcher:typeof fetch,api:'getQuote'|'getHistory',key:string,params:Record<string,string>) {
  // The vendor accepts a form POST. Keys are never put in URLs or surfaced in errors.
  const body=await json(fetcher,new URL('https://ondemand.websol.barchart.com/'+api+'.json'),{
    method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({...params,apikey:key}).toString(),
  });
  const code=object(body.status).code;
  if(code!==200)throw new SourceFailure(code===401||code===403?'denied':'unavailable');
  return rows(body.results).map(object);
}

function historyForContract(row:Fields,quote:Fields,venue:keyof typeof futureVenues) {
  return row.symbol===quote.symbol&&(row.mode==null||row.mode==='R')&&(row.flag==null||typeof row.flag==='string'&&row.flag.trim()==='')
    &&(row.exchange==null||futureVenues[venue].some(value=>value===row.exchange));
}

async function barchartQuote(market:Market,symbol:string,interval:Interval,options:Options,fetcher:typeof fetch,key:string):Promise<Quote> {
  const clock=()=>options.nowMs??Date.now();
  let contract:string|undefined;
  if(market!=='us'){
    contract=options.contract??yahooFutureContract(symbol,(await yahooChart(fetcher,symbol,'1d','5d')).meta);
    if(!contract||!matchesFutureContract(symbol,contract))throw new SourceFailure('unverified');
  }
  const instrument=contract??symbol, signed=symbol==='CL=F';
  const [r]=await barchart(fetcher,'getQuote',key,{symbols:instrument,fields:contract?'tradeDate,exchange':'tradeDate'});
  if(!r||r.symbol!==instrument)throw new SourceFailure('unverified');
  if(r.mode!=='R')throw new SourceFailure(r.mode==='I'||r.mode==='D'?'delayed':'unverified');
  // A flagged lastPrice can be a settlement, pre-open or closed-market
  // indication even when the account is entitled to a real-time feed.
  if(r.flag!=null && String(r.flag).trim()!=='')throw new SourceFailure('unverified');
  const futureVenue=market==='usf'?'CME':symbol==='CL=F'?'NYMEX':'COMEX';
  if(contract&&!futureVenues[futureVenue].some(code=>code===r.exchange))throw new SourceFailure('unverified');
  const {price,time}=confirm(market,sec(r.tradeTimestamp),r.lastPrice,clock(),signed);
  const date=tradeDate(market,time);
  if((r.tradeDate||contract) && r.tradeDate!==date)throw new SourceFailure('unverified');
  const sessionBar=readPrices({...r,close:price},signed);
  const venue=contract?futureVenue:'Barchart US';
  const quote:Quote={market,symbol,currency:'USD',price,time,quality:'realtime',venue,
    provider:'barchart',...(contract&&{contract}),...(sessionBar&&{sessionBar})};
  const bounds=quotePeriodBounds(market,interval,time);
  if(!bounds)return quote;
  if(interval==='1d'){
    if(sessionBar)quote.bar={...sessionBar,...bounds,interval};
    return quote;
  }
  try{
    const daily=calendar(interval);
    // A Globex session opens on the previous civil day. getHistory treats
    // an omitted endDate as the end of startDate; pass both dates explicitly.
    const first=contract&&!daily?commodityClock(bounds.start).date:tradeDate(market,bounds.start);
    const endDate=new Date(Date.parse(date+'T00:00:00Z')+86400000).toISOString().slice(0,10);
    const params:Record<string,string>={symbol:instrument,type:daily?'daily':'minutes',order:'desc',splits:'false',dividends:'false',
      startDate:first.replaceAll('-',''),endDate:endDate.replaceAll('-',''),maxRecords:daily?'35':String(Math.floor((time-bounds.start)/60)+3)};
    if(!daily)params.interval='1';
    const history=await barchart(fetcher,'getHistory',key,params);
    const observedAt=Math.floor(clock()/1000);
    const bars:Timed[]=[],days=new Map<string,QuoteOhlcv>();
    for(const row of history){
      if(row.symbol!==instrument||(contract&&!historyForContract(row,r,futureVenue)))continue;
      const bar=readPrices(row,signed);
      if(!bar||typeof row.tradingDay!=='string')continue;
      if(daily){days.set(row.tradingDay,bar);continue;}
      const timestamp=sec(row.timestamp);
      if(row.tradingDay===date&&Number.isSafeInteger(timestamp)&&timestamp%60===0)bars.push({...bar,time:timestamp});
    }
    if(daily&&sessionBar)days.set(date,sessionBar);
    const native=daily?fromDays(days,market,bounds,time,price):fromMinutes(bars,bounds,time);
    if(!native)return quote;
    if(!contract||daily){
      if(native.close===price)quote.bar={...native,...bounds,interval};
      return quote;
    }
    const minute=time-time%60;
    if(observedAt<minute||observedAt>=minute+60)return quote;
    if(native.close!==price){
      // A minute's timestamp denotes the period, not the time of its final
      // trade. Verify this close against a fresh exchange-stamped trade from
      // the history feed; the separate real-time quote has its own timestamp.
      const ticks=await barchart(fetcher,'getHistory',key,{symbol:instrument,type:'ticks',order:'desc',maxRecords:'50',
        startDate:params.startDate,endDate:params.endDate});
      if(clock()/1000>=minute+60||!ticks.some(tick=>{
        const at=sec(tick.timestamp);
        return historyForContract(tick,r,futureVenue)&&tick.tradingDay===date&&at>=minute&&at<=observedAt
          &&tick.tickPrice===native.close&&finite(tick.tickSize)&&Number.isSafeInteger(tick.tickSize)&&tick.tickSize>0;
      }))return quote;
    }
    quote.bar={...native,...bounds,interval,provider:'barchart',priceBasis:'barchart-contract-native',observedAt};
  }catch{/* A bar-history entitlement is independent of the live quote entitlement. */}
  return quote;
}

async function alpaca(symbol:string,fetcher:typeof fetch,nowMs:number,env:Record<string,string|undefined>):Promise<Quote>{
  const feed=env.APCA_DATA_FEED||'iex';
  if(feed!=='sip'&&feed!=='iex')throw new SourceFailure('unverified');
  const instrument=symbol.replace('-','.'), url=new URL('https://data.alpaca.markets/v2/stocks/trades/latest');
  url.search=new URLSearchParams({symbols:instrument,feed}).toString();
  const r=await json(fetcher,url,{headers:{'APCA-API-KEY-ID':env.APCA_API_KEY_ID!,'APCA-API-SECRET-KEY':env.APCA_API_SECRET_KEY!}});
  const trade=object(object(r.trades)[instrument]);
  const {time,price}=confirm('us',sec(trade.t),trade.p,nowMs,false);
  return {market:'us',symbol,currency:'USD',provider:'alpaca',quality:'realtime',venue:feed==='iex'?'IEX':'US SIP',time,price};
}

/** Server-side only. Receipt time cannot establish exchange real-time entitlement. */
export async function getLicensedLiveQuote(market:Market,symbol:string,interval:Interval,options:Options={}):Promise<Result> {
  const supported=market==='usf'?US_FUTURES_INSTRUMENTS.some(i=>i.symbol===symbol)
    :market==='commodity'?['GC=F','SI=F','CL=F'].includes(symbol)
    :market==='us'&&/^(?:\^[A-Z][A-Z0-9-]{0,14}|[A-Z][A-Z0-9]{0,9}(?:[.-][A-Z]{1,2})?)$/.test(symbol);
  if(!supported)return {status:'unverified'};
  // Public builds never inherit quote credentials from the host.
  const env=options.env??{}, nowMs=options.nowMs??Date.now(), fetcher=options.fetcher??fetch;
  const sources:(()=>Promise<Quote>)[]=[];
  if(env.BARCHART_API_KEY&&!symbol.startsWith('^'))sources.push(()=>barchartQuote(market,symbol,interval,options,fetcher,env.BARCHART_API_KEY!));
  if(market==='us'){
    if(!symbol.startsWith('^')&&env.APCA_API_KEY_ID && env.APCA_API_SECRET_KEY)sources.push(()=>alpaca(symbol,fetcher,nowMs,env));
    sources.push(()=>publicStock(symbol,interval,fetcher,()=>options.nowMs??Date.now()));
  }
  let failure:Status='unconfigured';
  for(const getQuote of sources){
    try{return {status:'quote',quote:await getQuote()};}
    catch(e){failure=e instanceof SourceFailure?e.status:'unavailable';}
  }
  return {status:failure};
}
