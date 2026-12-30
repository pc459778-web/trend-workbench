import type {Candle,Interval,MarketData} from './market-types';
import {bybitIntervals,equityPerpRegion,normalizePerpSymbol,PERP_INSTRUMENTS,perpSource,perpVenues,verifiedBybitEquityListing,type PerpVenue} from './perp-catalog.ts';

const basis='原始成交价格，不复权';
const venues:PerpVenue[]=['bybit','binance'];
const periods=Object.keys(bybitIntervals) as Interval[];
const day=86400000;
const duration:Record<Exclude<Interval,'1M'>,number>={'1m':60000,'5m':300000,'15m':900000,'30m':1800000,'1h':3600000,'4h':14400000,'1d':day,'1w':7*day};

function periodStart(time:number,interval:Interval) {
  if(interval==='1M'){const d=new Date(time);return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1);}
  const shift=interval==='1w'?3*day:0;
  return Math.floor((time+shift)/duration[interval])*duration[interval]-shift;
}
function periodEnd(start:number,interval:Interval){
  if(interval!=='1M')return start+duration[interval];
  const date=new Date(start);return Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,1);
}
const record=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const num=(x:unknown)=>typeof x==='number'||typeof x==='string'&&x.trim()!==''?Number(x):NaN;
function readCandles(rows:unknown[],interval:Interval,asOf:number,venue:PerpVenue,before?:number):Candle[] {
  const bars=new Map<number,Candle>();
  for(const row of rows){
    if(!Array.isArray(row))continue;
    const [start,open,high,low,close,volume]=row.slice(0,6).map(num);
    if(!Number.isSafeInteger(start)||start<=0||start>asOf||start!==periodStart(start,interval)
      ||![open,high,low,close,volume].every(Number.isFinite)||volume<0||low<=0
      ||low>Math.min(open,close)||high<Math.max(open,close))continue;
    const end=periodEnd(start,interval);
    if(venue==='binance'&&num(row[6])!==end-1)continue;
    if(before!==undefined&&(end>before*1000||end>asOf))continue;
    if(bars.has(start))throw new Error('永续合约K线包含重复的周期。');
    bars.set(start,{time:start/1000,open,high,low,close,volume,closed:end<=asOf});
  }
  return [...bars.values()].sort((a,b)=>a.time-b.time);
}

/** Both venues publish last-trade OHLC and base-asset volume. The chart and
 * each of its older pages always belong to a single verified linear contract. */
export function createPerpClient(fetcher:typeof fetch=(url,init)=>fetch(url,init),now:()=>number=Date.now) {
  const verified=new Map<string,{expires:number;pending:Promise<number|undefined>}>();
  const preferred=new Map<string,PerpVenue>();
  async function get(url:string,pair:string,signal?:AbortSignal) {
    const timeout=AbortSignal.timeout(verifiedBybitEquityListing(pair)?18000:6500);
    const res=await fetcher(url,{headers:{Accept:'application/json'},credentials:'omit',signal:signal?AbortSignal.any([timeout,signal]):timeout});
    if(!res.ok)throw new Error('永续行情源暂不可用。');
    return {body:await res.json(),httpDate:Date.parse(res.headers.get('date')??'')};
  }
  async function verify(venue:PerpVenue,pair:string) {
    const key=venue+':'+pair;
    const cached=verified.get(key);
    if(cached&&cached.expires>now())return cached.pending;
    const base=pair.slice(0,-4);
    const equityRegion=equityPerpRegion(pair);
    const bybitEquity=verifiedBybitEquityListing(pair);
    function listingStart(value:unknown){
      const timestamp=num(value);
      if(!Number.isSafeInteger(timestamp)||timestamp<=0||timestamp>now())throw new Error('无法确认当前永续合约的上市时间。');
      return timestamp;
    }
    const pending=(async()=>{
      if(venue==='bybit'){
        const {body}=await get('https://api.bybit.com/v5/market/instruments-info?category=linear&symbol='+pair,pair);
        const meta=record(body),r=record(meta.result),item=record(Array.isArray(r.list)?r.list[0]:null);
        if(meta.retCode===0&&r?.category==='linear'&&item?.symbol===pair&&item.baseCoin===base&&item.quoteCoin==='USDT'
          &&item.settleCoin==='USDT'&&item.contractType==='LinearPerpetual'&&item.status==='Trading'){
          if(!equityRegion)return;
          if(bybitEquity&&Object.entries(bybitEquity).every(([field,value])=>item[field]===value))return listingStart(item.launchTime);
        }
      }else{
        const {body}=await get('https://fapi.binance.com/fapi/v1/exchangeInfo',pair);
        const symbols=record(body).symbols;
        const item=Array.isArray(symbols)?symbols.map(record).find(s=>s.symbol===pair):null;
        if(item?.pair===pair&&item.baseAsset===base&&item.quoteAsset==='USDT'&&item.marginAsset==='USDT'&&item.status==='TRADING'){
          if(equityRegion ? item.contractType==='TRADIFI_PERPETUAL'&&item.underlyingType===equityRegion : item.contractType==='PERPETUAL'){
            return bybitEquity?listingStart(item.onboardDate):undefined;
          }
        }
      }
      throw new Error('永续合约类型或结算币种无法核对。');
    })();
    verified.set(key,{expires:now()+5*60000,pending});
    try{return await pending;}catch(error){if(verified.get(key)?.pending===pending)verified.delete(key);throw error;}
  }
  async function load(venue:PerpVenue,pair:string,interval:Interval,count:number,before?:number,signal?:AbortSignal) {
    signal?.throwIfAborted();
    const params=new URLSearchParams({symbol:pair,limit:String(count),interval:venue==='bybit'?bybitIntervals[interval]:interval});
    if(venue==='bybit')params.set('category','linear');
    if(before!==undefined)params.set(venue==='bybit'?'end':'endTime',String(before*1000-1));
    const address=venue==='bybit'?'https://api.bybit.com/v5/market/kline':'https://fapi.binance.com/fapi/v1/klines';
    const requestBars=()=>get(address+'?'+params,pair,signal);
    // The small symbol lookup and the latest page can travel together. Only
    // publish the page after the exchange has identified the underlying stock.
    const identity=verify(venue,pair);
    const started=now();
    let listedAt:number|undefined, page:Awaited<ReturnType<typeof get>>;
    if(verifiedBybitEquityListing(pair)&&before===undefined){
      [listedAt,page]=await Promise.all([identity,requestBars()]);
    }else{
      listedAt=await identity;
      signal?.throwIfAborted();
      if(listedAt!==undefined&&before!==undefined&&before*1000<=listedAt)return [];
      page=await requestBars();
    }
    const {body,httpDate}=page;
    let rows:unknown=body,asOf=Number.isFinite(httpDate)?Math.min(started,httpDate):started;
    if(venue==='bybit'){
      const meta=record(body),result=record(meta.result),time=meta.time;
      if(meta.retCode!==0||result.category!=='linear'||result.symbol!==pair||typeof time!=='number'||!Number.isSafeInteger(time))
        throw new Error('永续合约K线与所选标的不匹配。');
      rows=result.list;
      asOf=Math.min(now(),time);
    }
    if(!Array.isArray(rows))throw new Error('永续合约K线格式无效。');
    const candles=readCandles(rows,interval,asOf,venue,before).slice(-count);
    // An empty verified page is an exchange boundary. A page of malformed
    // or out-of-window bars is a provider failure and may be retried.
    if(!candles.length&&(!before||rows.length))throw new Error('未取得有效的永续合约K线。');
    if(listedAt===undefined)return candles;
    const currentListing=candles.filter(bar=>bar.time*1000>=periodStart(listedAt,interval));
    if(!currentListing.length&&before===undefined)throw new Error('未取得当前上市合约的K线。');
    return currentListing;
  }
  function listing(rawSymbol:string,interval:Interval,count:number) {
    const symbol=normalizePerpSymbol(rawSymbol);
    const instrument=PERP_INSTRUMENTS.find(i=>i.symbol===symbol);
    if(!instrument||!Object.hasOwn(bybitIntervals,interval)||!Number.isSafeInteger(count)||count<1||count>1000)
      throw new Error('永续合约代码、周期或数量无效。');
    return {instrument,pair:instrument.symbol.split('-')[0]};
  }
  async function getPerpCandles(symbol:string,interval:Interval,limit=800,signal?:AbortSignal):Promise<MarketData> {
    const {instrument,pair}=listing(symbol,interval,limit);
    const first=preferred.get(pair)??'bybit';
    let best:MarketData|undefined;
    const bybitEquity=verifiedBybitEquityListing(pair);
    const candidates:PerpVenue[]=equityPerpRegion(pair)&&!bybitEquity?['binance']:[first,...venues.filter(v=>v!==first)];
    for(const venue of candidates){
      try{
        const candles=await load(venue,pair,interval,limit,undefined,signal);
        const data:MarketData={instrument:{...instrument,exchange:perpVenues[venue]},candles,interval,asOf:new Date(now()).toISOString(),
          source:perpSource(venue,pair),adjustment:basis,delayNotice:'USDT 线性永续合约 · 全天连续交易',availableIntervals:[...periods],warnings:[]};
        if(candles.at(-1)!.time*1000===periodStart(now(),interval)){
          preferred.set(pair,venue);
          return data;
        }
        if(!best||candles.at(-1)!.time>best.candles.at(-1)!.time)best=data;
      }catch{signal?.throwIfAborted(); /* Try the other verified contract feed. */ }
    }
    if(best&&!bybitEquity)return best;
    throw new Error('未能取得该 USDT 永续合约的行情，请稍后刷新。');
  }
  async function getPerpHistory(symbol:string,interval:Interval,limit:number,before:number,source:string,adjustment:string,signal?:AbortSignal):Promise<Candle[]|null>{
    const {pair}=listing(symbol,interval,limit);
    const venue=venues.find(v=>perpSource(v,pair)===source);
    if(!venue||adjustment!==basis||(equityPerpRegion(pair)&&venue==='bybit'&&!verifiedBybitEquityListing(pair)))return null;
    if(!Number.isSafeInteger(before)||before<=0||before*1000>now())throw new Error('历史K线游标无效。');
    return load(venue,pair,interval,limit,before,signal);
  }
  return {getPerpCandles,getPerpHistory};
}

export const {getPerpCandles,getPerpHistory}=createPerpClient();
