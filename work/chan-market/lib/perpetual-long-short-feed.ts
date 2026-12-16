import type {PerpetualVenue} from './perpetual-positioning.ts';
import type {LongShortSeries} from './perpetual-api-request.ts';
export interface LongShortPoint {
 venue:PerpetualVenue;instrumentId:string;periodTime:number;timestampBasis:'period_end'|'unknown';
 series:LongShortSeries;ratio:number;longShare:number|null;shortShare:number|null;shareBasis:'exchange_reported'|'derived_from_ratio'|'unavailable';
}
export interface LongShortHistoryResult {
 venue:PerpetualVenue;instrumentId:string;period:string;series:LongShortSeries;points:LongShortPoint[];
 limited:boolean;warnings:string[];source:string;expectedIntervalSeconds:number;gapCount:number;missingSlots:number;coveragePct:number|null;maxGapSeconds:number;latestAgeSeconds:number|null;stale:boolean;
}
export interface LongShortFetchOptions {
 instrumentId:string;period:string;series?:LongShortSeries;limit?:number;asOf?:number;signal?:AbortSignal;fetcher?:typeof fetch;
}
const finite=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v);
const PERIOD_SECONDS:Record<string,number>={'5m':300,'15m':900,'30m':1800,'1h':3600,'2h':7200,'4h':14400,'6h':21600,'12h':43200,'1d':86400,'1H':3600,'2H':7200,'4H':14400,'6H':21600,'12H':43200,'1D':86400};
function epoch(value:unknown):number|null{const n=typeof value==='string'&&value.trim()?Number(value):value;return finite(n)&&n>0?Math.floor(n/1000):null;}
function coverage(points:readonly LongShortPoint[],intervalSeconds:number){
 let gapCount=0,missingSlots=0,maxGapSeconds=0;
 for(let i=1;i<points.length;i++){const gap=points[i].periodTime-points[i-1].periodTime;maxGapSeconds=Math.max(maxGapSeconds,gap);if(gap>intervalSeconds+2){gapCount++;missingSlots+=Math.max(1,Math.round(gap/intervalSeconds)-1);}}
 return {expectedIntervalSeconds:intervalSeconds,gapCount,missingSlots,coveragePct:points.length<2?null:100*(points.length-1)/(points.length-1+missingSlots),maxGapSeconds};
}
function empty(venue:PerpetualVenue,instrumentId:string,period:string,series:LongShortSeries,reason:string):LongShortHistoryResult{
 return {venue,instrumentId,period,series,points:[],limited:true,warnings:[reason],source:venue,expectedIntervalSeconds:PERIOD_SECONDS[period]??0,gapCount:0,missingSlots:0,coveragePct:null,maxGapSeconds:0,latestAgeSeconds:null,stale:false};
}
async function getJson(url:string,fetcher:typeof fetch,signal?:AbortSignal):Promise<unknown>{
 const response=await fetcher(url,{method:'GET',headers:{accept:'application/json'},signal});if(!response.ok)throw new Error('HTTP '+response.status);return response.json();
}
/** Public Binance global account ratio. Top-trader endpoints are deliberately excluded because they require an API key. */
export async function fetchBinanceGlobalLongShortRatio(options:LongShortFetchOptions):Promise<LongShortHistoryResult>{
 const {instrumentId,period}=options,series=options.series??'global-accounts',limit=options.limit??100,asOf=options.asOf??Math.floor(Date.now()/1000);
 if(!/^[A-Z0-9_]{3,30}$/.test(instrumentId)||series!=='global-accounts'||!Number.isSafeInteger(limit)||limit<2||limit>500||!PERIOD_SECONDS[period]||!finite(asOf)||asOf<=0)
  return empty('Binance',instrumentId,period,series,'Binance 多空比例请求参数无效。');
 const url=new URL('https://fapi.binance.com/futures/data/globalLongShortAccountRatio');
 url.searchParams.set('symbol',instrumentId);url.searchParams.set('period',period);url.searchParams.set('limit',String(limit));
 try{
  const raw=await getJson(url.toString(),options.fetcher??fetch,options.signal);if(!Array.isArray(raw))return empty('Binance',instrumentId,period,series,'Binance 多空比例响应格式无效。');
  const points:LongShortPoint[]=[];
  for(const item of raw){
   if(!item||typeof item!=='object')return empty('Binance',instrumentId,period,series,'Binance 多空比例记录格式无效。');
   const row=item as Record<string,unknown>,periodTime=epoch(row.timestamp),ratio=Number(row.longShortRatio),longShare=Number(row.longAccount),shortShare=Number(row.shortAccount);
   if(row.symbol!==instrumentId||periodTime===null||periodTime>asOf||!finite(ratio)||ratio<=0||!finite(longShare)||!finite(shortShare)||longShare<0||shortShare<0||longShare>1||shortShare>1||Math.abs(longShare+shortShare-1)>0.02)
    return empty('Binance',instrumentId,period,series,'Binance 多空比例含未来、无效或合约不匹配记录。');
   points.push({venue:'Binance',instrumentId,periodTime,timestampBasis:'period_end',series,ratio,longShare,shortShare,shareBasis:'exchange_reported'});
  }
  points.sort((a,b)=>a.periodTime-b.periodTime);
  if(points.some((p,i)=>i>0&&p.periodTime<=points[i-1].periodTime))return empty('Binance',instrumentId,period,series,'Binance 多空比例时间戳重复。');
  const latestAgeSeconds=points.length?Math.max(0,asOf-points[points.length-1].periodTime):null,stale=latestAgeSeconds!==null&&latestAgeSeconds>PERIOD_SECONDS[period]*2;
  return {venue:'Binance',instrumentId,period,series,points,limited:points.length===limit,warnings:[...(points.length<2?['多空比例样本不足。']:[]),...(stale?['最新多空比例超过两个采样周期未更新，标记为过期。']:[])],source:'Binance USDⓈ-M globalLongShortAccountRatio',latestAgeSeconds,stale,...coverage(points,PERIOD_SECONDS[period])};
 }catch(error){return empty('Binance',instrumentId,period,series,'Binance 多空比例请求失败：'+(error instanceof Error?error.message:'未知错误'));}
}
/** OKX public contract account/top-trader ratios. Shares are derived from the published long/short ratio, never presented as raw exchange fields. */
export async function fetchOkxLongShortRatio(options:LongShortFetchOptions):Promise<LongShortHistoryResult>{
 const {instrumentId,period}=options,series=options.series??'global-accounts',limit=options.limit??100,asOf=options.asOf??Math.floor(Date.now()/1000);
 const paths:Record<LongShortSeries,string>={'global-accounts':'long-short-account-ratio-contract','top-accounts':'long-short-account-ratio-contract-top-trader','top-positions':'long-short-position-ratio-contract-top-trader'};
 if(!/^[A-Z0-9-]{3,40}-SWAP$/.test(instrumentId)||!paths[series]||!['5m','15m','30m','1H','2H','4H','6H','12H','1D'].includes(period)||!Number.isSafeInteger(limit)||limit<2||limit>100||!finite(asOf)||asOf<=0)
  return empty('OKX',instrumentId,period,series,'OKX 多空比例请求参数无效。');
 const url=new URL('https://www.okx.com/api/v5/rubik/stat/contracts/'+paths[series]);
 url.searchParams.set('instId',instrumentId);url.searchParams.set('period',period);url.searchParams.set('limit',String(limit));
 try{
  const raw=await getJson(url.toString(),options.fetcher??fetch,options.signal);
  if(!raw||typeof raw!=='object')return empty('OKX',instrumentId,period,series,'OKX 多空比例响应格式无效。');
  const envelope=raw as Record<string,unknown>;if(envelope.code!=='0'||!Array.isArray(envelope.data))return empty('OKX',instrumentId,period,series,'OKX 多空比例返回非成功状态。');
  const points:LongShortPoint[]=[];
  for(const item of envelope.data){
   if(!Array.isArray(item)||item.length<2)return empty('OKX',instrumentId,period,series,'OKX 多空比例记录格式无效。');
   const periodTime=epoch(item[0]),ratio=Number(item[1]);
   if(periodTime===null||periodTime>asOf||!finite(ratio)||ratio<=0)return empty('OKX',instrumentId,period,series,'OKX 多空比例含未来或无效记录。');
   points.push({venue:'OKX',instrumentId,periodTime,timestampBasis:'unknown',series,ratio,longShare:ratio/(1+ratio),shortShare:1/(1+ratio),shareBasis:'derived_from_ratio'});
  }
  points.sort((a,b)=>a.periodTime-b.periodTime);
  if(points.some((p,i)=>i>0&&p.periodTime<=points[i-1].periodTime))return empty('OKX',instrumentId,period,series,'OKX 多空比例时间戳重复。');
  const latestAgeSeconds=points.length?Math.max(0,asOf-points[points.length-1].periodTime):null,stale=latestAgeSeconds!==null&&latestAgeSeconds>PERIOD_SECONDS[period]*2;
  return {venue:'OKX',instrumentId,period,series,points,limited:points.length===limit,warnings:[...(points.length<2?['多空比例样本不足。']:[]),...(stale?['最新多空比例原始时间戳超过两个采样周期，标记为过期；OKX 时间戳周期语义仍未确认。']:[])],source:'OKX Rubik contract long-short ratio',latestAgeSeconds,stale,...coverage(points,PERIOD_SECONDS[period])};
 }catch(error){return empty('OKX',instrumentId,period,series,'OKX 多空比例请求失败：'+(error instanceof Error?error.message:'未知错误'));}
}
