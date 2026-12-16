import type {OpenInterestPoint,PerpetualVenue} from './perpetual-positioning.ts';

export interface OpenInterestFetchOptions {
 instrumentId:string;period:'5m'|'15m'|'30m'|'1h'|'2h'|'4h'|'1H'|'2H'|'4H';limit?:number;
 asOf?:number;signal?:AbortSignal;fetcher?:typeof fetch;
}
const PERIOD_SECONDS:Record<OpenInterestFetchOptions['period'],number>={
 '5m':300,'15m':900,'30m':1800,'1h':3600,'2h':7200,'4h':14400,
 '1H':3600,'2H':7200,'4H':14400,
};
export interface OpenInterestFetchResult {
 venue:PerpetualVenue;instrumentId:string;period:string;points:OpenInterestPoint[];
 limited:boolean;warnings:string[];source:string;
 expectedIntervalSeconds:number;gapCount:number;missingSlots:number;coveragePct:number|null;maxGapSeconds:number;
}
const finite=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v);
const safeLimit=(value:number|undefined,max:number)=>Number.isSafeInteger(value??100)&&(value??100)>=2&&(value??100)<=max;
function unavailable(venue:PerpetualVenue,instrumentId:string,period:string,reason:string):OpenInterestFetchResult{
 return {venue,instrumentId,period,points:[],limited:true,warnings:[reason],source:venue,expectedIntervalSeconds:0,gapCount:0,missingSlots:0,coveragePct:null,maxGapSeconds:0};
}
function coverage(points:readonly OpenInterestPoint[],intervalSeconds:number){
 let gapCount=0,missingSlots=0,maxGapSeconds=0;
 for(let i=1;i<points.length;i++){
  const gap=points[i].periodTime-points[i-1].periodTime;
  maxGapSeconds=Math.max(maxGapSeconds,gap);
  if(gap>intervalSeconds+2){
   gapCount++;
   missingSlots+=Math.max(1,Math.round(gap/intervalSeconds)-1);
  }
 }
 const coveragePct=points.length<2?null:100*(points.length-1)/(points.length-1+missingSlots);
 return {expectedIntervalSeconds:intervalSeconds,gapCount,missingSlots,coveragePct,maxGapSeconds};
}
function toEpochSeconds(value:unknown):number|null{
 const n=typeof value==='string'&&value.trim()?Number(value):value;
 return finite(n)&&n>0?Math.floor(n/1000):null;
}
async function requestJson(url:string,fetcher:typeof fetch,signal?:AbortSignal):Promise<unknown>{
 const response=await fetcher(url,{method:'GET',headers:{accept:'application/json'},signal});
 if(!response.ok)throw new Error('HTTP '+response.status);
 return response.json();
}
/** Public Binance USDⓈ-M OI statistics. History is capped at 500 records / one month by the venue. */
export async function fetchBinanceOpenInterestHistory(options:OpenInterestFetchOptions):Promise<OpenInterestFetchResult>{
 const {instrumentId,period}=options,limit=options.limit??100,now=options.asOf??Math.floor(Date.now()/1000);
 if(!/^[A-Z0-9_]{3,30}$/.test(instrumentId)||!safeLimit(options.limit,500)||
  !['5m','15m','30m','1h','2h','4h'].includes(period)||!finite(now)||now<=0)
  return unavailable('Binance',instrumentId,period,'Binance OI 请求参数无效。');
 const fetcher=options.fetcher??fetch;
 const url=new URL('https://fapi.binance.com/futures/data/openInterestHist');
 url.searchParams.set('symbol',instrumentId);url.searchParams.set('period',period);url.searchParams.set('limit',String(limit));
 try{
  const raw=await requestJson(url.toString(),fetcher,options.signal);
  if(!Array.isArray(raw))return unavailable('Binance',instrumentId,period,'Binance OI 响应格式无效。');
  const points:OpenInterestPoint[]=[];
  for(const item of raw){
   if(!item||typeof item!=='object')return unavailable('Binance',instrumentId,period,'Binance OI 记录格式无效。');
   const row=item as Record<string,unknown>,periodEnd=toEpochSeconds(row.timestamp),oi=Number(row.sumOpenInterest),price=Number(row.sumOpenInterestValue);
   if(row.symbol!==instrumentId||periodEnd===null||periodEnd>now||!finite(oi)||oi<=0||!finite(price)||price<=0)
    return unavailable('Binance',instrumentId,period,'Binance OI 含未来、无效或合约不匹配记录。');
   points.push({venue:'Binance',instrumentId,periodTime:periodEnd,timestampBasis:'candle_close',oiUsd:price});
  }
  points.sort((a,b)=>a.periodTime-b.periodTime);
  if(points.some((p,i)=>i>0&&p.periodTime<=points[i-1].periodTime))
   return unavailable('Binance',instrumentId,period,'Binance OI 时间戳重复。');
  return {venue:'Binance',instrumentId,period,points,limited:points.length===limit,warnings:points.length<2?['OI 历史样本不足。']:[],source:'Binance USDⓈ-M openInterestHist',...coverage(points,PERIOD_SECONDS[period])};
 }catch(error){return unavailable('Binance',instrumentId,period,'Binance OI 请求失败：'+(error instanceof Error?error.message:'未知错误'));}
}
/** Public OKX contract OI history. The response is native USD value, never mixed with contract/coin units. */
export async function fetchOkxOpenInterestHistory(options:OpenInterestFetchOptions):Promise<OpenInterestFetchResult>{
 const {instrumentId,period}=options,limit=options.limit??100,now=options.asOf??Math.floor(Date.now()/1000);
 if(!/^[A-Z0-9-]{3,40}-SWAP$/.test(instrumentId)||!safeLimit(options.limit,100)||
  !['5m','15m','30m','1H','2H','4H'].includes(period)||!finite(now)||now<=0)
  return unavailable('OKX',instrumentId,period,'OKX OI 请求参数无效。');
 const fetcher=options.fetcher??fetch;
 const url=new URL('https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-history');
 url.searchParams.set('instId',instrumentId);url.searchParams.set('period',period);url.searchParams.set('limit',String(limit));
 try{
  const raw=await requestJson(url.toString(),fetcher,options.signal);
  if(!raw||typeof raw!=='object')return unavailable('OKX',instrumentId,period,'OKX OI 响应格式无效。');
  const envelope=raw as Record<string,unknown>;
  if(envelope.code!=='0'||!Array.isArray(envelope.data))return unavailable('OKX',instrumentId,period,'OKX OI 返回非成功状态。');
  const points:OpenInterestPoint[]=[];
  for(const item of envelope.data){
   if(!Array.isArray(item)||item.length<4)return unavailable('OKX',instrumentId,period,'OKX OI 记录格式无效。');
   const periodEnd=toEpochSeconds(item[0]),oiUsd=Number(item[3]);
   if(periodEnd===null||periodEnd>now||!finite(oiUsd)||oiUsd<=0)
    return unavailable('OKX',instrumentId,period,'OKX OI 含未来或无效记录。');
   points.push({venue:'OKX',instrumentId,periodTime:periodEnd,timestampBasis:'unknown',oiUsd});
  }
  points.sort((a,b)=>a.periodTime-b.periodTime);
  if(points.some((p,i)=>i>0&&p.periodTime<=points[i-1].periodTime))
   return unavailable('OKX',instrumentId,period,'OKX OI 时间戳重复。');
  return {venue:'OKX',instrumentId,period,points,limited:points.length===limit,warnings:points.length<2?['OI 历史样本不足。']:[],source:'OKX contracts open-interest-history',...coverage(points,PERIOD_SECONDS[period])};
 }catch(error){return unavailable('OKX',instrumentId,period,'OKX OI 请求失败：'+(error instanceof Error?error.message:'未知错误'));}
}
