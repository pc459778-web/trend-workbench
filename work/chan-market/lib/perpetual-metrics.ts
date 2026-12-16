import type { Interval } from './market-types.ts';
import type { OpenInterestSample } from './short-term-energy.ts';

export interface PerpetualFlowSample {
  time:number;
  takerBuyBase:number;
  takerSellBase:number;
}
export interface PerpetualMetrics {
  symbol:string;
  venue:'Binance USDⓈ-M';
  interval:'5m'|'15m';
  status:'ready'|'partial'|'unavailable';
  asOf:number;
  flow:PerpetualFlowSample[];
  openInterest:OpenInterestSample[];
  fundingRate:number|null;
  nextFundingTime:number|null;
  warnings:string[];
}
type Fetcher=(url:string,init?:RequestInit)=>Promise<Response>;
const number=(value:unknown)=>typeof value==='string'&&value.trim()!==''?Number(value):typeof value==='number'?value:NaN;
const valid=(value:number)=>Number.isFinite(value)&&value>=0;
const periods:Record<'5m'|'15m',number>={'5m':300,'15m':900};

/**
 * Public, read-only Binance USDⓈ-M perpetual metrics.
 * Kline taker volume timestamps are candle opens; OI statistics timestamps
 * are documented as period ends. Those distinct semantics are preserved.
 */
export function createPerpetualMetricsReader(fetcher:Fetcher=(url,init)=>fetch(url,init),now:()=>number=Date.now){
  return async function getPerpetualMetrics(params:URLSearchParams):Promise<PerpetualMetrics>{
    const symbol=(params.get('symbol')??'').trim().toUpperCase();
    const interval=params.get('interval');
    if(!/^[A-Z0-9]{4,30}USDT$/.test(symbol)||!(interval==='5m'||interval==='15m'))
      throw new RangeError('合约行情只支持有效的USDT永续交易对及5m/15m周期。');
    const warnings:string[]=[];
    const request=async(url:string)=>{
      const response=await fetcher(url,{method:'GET',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(7000),headers:{Accept:'application/json'}});
      if(!response.ok)throw new Error('HTTP '+response.status);
      return response.json() as Promise<unknown>;
    };
    const base='https://fapi.binance.com';
    const [klines,oi,premium]=await Promise.allSettled([
      request(base+'/fapi/v1/klines?'+new URLSearchParams({symbol,interval,limit:'30'})),
      request(base+'/futures/data/openInterestHist?'+new URLSearchParams({symbol,period:interval,limit:'30'})),
      request(base+'/fapi/v1/premiumIndex?'+new URLSearchParams({symbol})),
    ]);
    const flow:PerpetualFlowSample[]=[];
    if(klines.status==='fulfilled'&&Array.isArray(klines.value)){
      for(const row of klines.value){
        if(!Array.isArray(row)||row.length<12)continue;
        const time=number(row[0]),volume=number(row[5]),buy=number(row[9]),closeTime=number(row[6]);
        if(!Number.isFinite(time)||!valid(volume)||!valid(buy)||buy>volume||!Number.isFinite(closeTime)||closeTime>=now()-2000)continue;
        flow.push({time:time/1000,takerBuyBase:buy,takerSellBase:volume-buy});
      }
      if(!flow.length)warnings.push('合约K线未返回可用的已收盘主动买卖成交量。');
    }else warnings.push('Binance合约K线主动买卖成交量暂不可用。');

    const openInterest:OpenInterestSample[]=[];
    if(oi.status==='fulfilled'&&Array.isArray(oi.value)){
      for(const row of oi.value){
        if(!row||typeof row!=='object')continue;
        const r=row as Record<string,unknown>,time=number(r.timestamp),value=number(r.sumOpenInterestValue);
        if(r.symbol!==symbol||!Number.isFinite(time)||!Number.isFinite(value)||value<=0)continue;
        openInterest.push({time:time/1000,openInterestUsd:value,timestampBasis:'candle_close'});
      }
      openInterest.sort((a,b)=>a.time-b.time);
      if(openInterest.length<2)warnings.push('合约OI历史样本不足，OI不参与评分。');
    }else warnings.push('Binance合约OI历史暂不可用。');

    let fundingRate:number|null=null,nextFundingTime:number|null=null;
    if(premium.status==='fulfilled'&&premium.value&&typeof premium.value==='object'){
      const r=premium.value as Record<string,unknown>,rate=number(r.lastFundingRate),next=number(r.nextFundingTime);
      if(r.symbol===symbol&&Number.isFinite(rate)&&Number.isFinite(next)){
        fundingRate=rate;nextFundingTime=next;
      }else warnings.push('合约资金费率响应缺少匹配的交易对或有效字段。');
    }else warnings.push('Binance合约资金费率暂不可用。');

    const asOf=now();
    const ready=flow.length>0&&openInterest.length>=2&&fundingRate!==null;
    return {symbol,venue:'Binance USDⓈ-M',interval,status:ready?'ready':flow.length||openInterest.length||fundingRate!==null?'partial':'unavailable',
      asOf,flow,openInterest,fundingRate,nextFundingTime,warnings};
  };
}
export const getPerpetualMetrics=createPerpetualMetricsReader();
