import type {PerpetualVenue} from './perpetual-positioning.ts';
export interface FundingRatePoint {
 venue:PerpetualVenue;instrumentId:string;settlementTime:number;
 predictedRate:number|null;realizedRate:number|null;
}
export interface FundingHistoryResult {
 venue:PerpetualVenue;instrumentId:string;points:FundingRatePoint[];
 limited:boolean;warnings:string[];source:string;
}
export interface FundingHistoryOptions {
 instrumentId:string;limit?:number;asOf?:number;signal?:AbortSignal;fetcher?:typeof fetch;
}
const finite=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v);
const epoch=(v:unknown):number|null=>{const n=typeof v==='string'&&v.trim()?Number(v):v;return finite(n)&&n>0?Math.floor(n/1000):null;};
function empty(venue:PerpetualVenue,instrumentId:string,reason:string):FundingHistoryResult{
 return {venue,instrumentId,points:[],limited:true,warnings:[reason],source:venue};
}
async function getJson(url:string,fetcher:typeof fetch,signal?:AbortSignal):Promise<unknown>{
 const response=await fetcher(url,{method:'GET',headers:{accept:'application/json'},signal});
 if(!response.ok)throw new Error('HTTP '+response.status);
 return response.json();
}
function parseRate(v:unknown):number|null{
 if(v===undefined||v===null||v==='')return null;
 const n=Number(v);return finite(n)?n:null;
}
/** Binance funding history records are settled funding events. */
export async function fetchBinanceFundingHistory(options:FundingHistoryOptions):Promise<FundingHistoryResult>{
 const {instrumentId}=options,limit=options.limit??100,asOf=options.asOf??Math.floor(Date.now()/1000);
 if(!/^[A-Z0-9_]{3,30}$/.test(instrumentId)||!Number.isSafeInteger(limit)||limit<1||limit>1000||!finite(asOf)||asOf<=0)
  return empty('Binance',instrumentId,'Binance 资金费率请求参数无效。');
 const url=new URL('https://fapi.binance.com/fapi/v1/fundingRate');
 url.searchParams.set('symbol',instrumentId);url.searchParams.set('limit',String(limit));
 try{
  const raw=await getJson(url.toString(),options.fetcher??fetch,options.signal);
  if(!Array.isArray(raw))return empty('Binance',instrumentId,'Binance 资金费率响应格式无效。');
  const points:FundingRatePoint[]=[];
  for(const item of raw){
   if(!item||typeof item!=='object')return empty('Binance',instrumentId,'Binance 资金费率记录格式无效。');
   const row=item as Record<string,unknown>,settlementTime=epoch(row.fundingTime),rate=parseRate(row.fundingRate);
   if(row.symbol!==instrumentId||settlementTime===null||settlementTime>asOf||rate===null)
    return empty('Binance',instrumentId,'Binance 资金费率含未来、无效或合约不匹配记录。');
   points.push({venue:'Binance',instrumentId,settlementTime,predictedRate:null,realizedRate:rate});
  }
  points.sort((a,b)=>a.settlementTime-b.settlementTime);
  if(points.some((p,i)=>i>0&&p.settlementTime<=points[i-1].settlementTime))
   return empty('Binance',instrumentId,'Binance 资金费率时间戳重复。');
  return {venue:'Binance',instrumentId,points,limited:points.length<limit,warnings:[],source:'Binance USDⓈ-M fundingRate history'};
 }catch(error){return empty('Binance',instrumentId,'Binance 资金费率请求失败：'+(error instanceof Error?error.message:'未知错误'));}
}
/** OKX exposes forecast fundingRate and realizedRate separately; never substitute one for the other. */
export async function fetchOkxFundingHistory(options:FundingHistoryOptions):Promise<FundingHistoryResult>{
 const {instrumentId}=options,limit=options.limit??100,asOf=options.asOf??Math.floor(Date.now()/1000);
 if(!/^[A-Z0-9-]{3,40}-SWAP$/.test(instrumentId)||!Number.isSafeInteger(limit)||limit<1||limit>400||!finite(asOf)||asOf<=0)
  return empty('OKX',instrumentId,'OKX 资金费率请求参数无效。');
 const url=new URL('https://www.okx.com/api/v5/public/funding-rate-history');
 url.searchParams.set('instId',instrumentId);url.searchParams.set('limit',String(limit));
 try{
  const raw=await getJson(url.toString(),options.fetcher??fetch,options.signal);
  if(!raw||typeof raw!=='object')return empty('OKX',instrumentId,'OKX 资金费率响应格式无效。');
  const envelope=raw as Record<string,unknown>;
  if(envelope.code!=='0'||!Array.isArray(envelope.data))return empty('OKX',instrumentId,'OKX 资金费率返回非成功状态。');
  const points:FundingRatePoint[]=[];
  for(const item of envelope.data){
   if(!item||typeof item!=='object')return empty('OKX',instrumentId,'OKX 资金费率记录格式无效。');
   const row=item as Record<string,unknown>,settlementTime=epoch(row.fundingTime);
   const predictedRate=parseRate(row.fundingRate),realizedRate=parseRate(row.realizedRate);
   if(row.instId!==instrumentId||settlementTime===null||settlementTime>asOf||
    (predictedRate===null&&realizedRate===null))
    return empty('OKX',instrumentId,'OKX 资金费率含未来、无效或合约不匹配记录。');
   points.push({venue:'OKX',instrumentId,settlementTime,predictedRate,realizedRate});
  }
  points.sort((a,b)=>a.settlementTime-b.settlementTime);
  if(points.some((p,i)=>i>0&&p.settlementTime<=points[i-1].settlementTime))
   return empty('OKX',instrumentId,'OKX 资金费率时间戳重复。');
  return {venue:'OKX',instrumentId,points,limited:points.length<limit,warnings:[],source:'OKX public funding-rate-history'};
 }catch(error){return empty('OKX',instrumentId,'OKX 资金费率请求失败：'+(error instanceof Error?error.message:'未知错误'));}
}
