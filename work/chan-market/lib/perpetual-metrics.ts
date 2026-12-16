import type { OpenInterestSample } from './short-term-energy.ts';

export interface PerpetualFlowSample {
  time:number;
  takerBuyBase:number;
  takerSellBase:number;
}
export interface PerpetualMetrics {
  symbol:string;
  venue:'Binance USDⓈ-M'|'OKX USDT-SWAP';
  interval:'5m'|'15m';
  status:'ready'|'partial'|'unavailable';
  asOf:number;
  flow:PerpetualFlowSample[];
  openInterest:OpenInterestSample[];
  fundingRate:number|null;
  nextFundingTime:number|null;
  /** Fresh exchange reference price for live entry-zone checks; never inferred from a candle close. */
  referencePrice?:number|null;
  referencePriceAsOf?:number|null;
  warnings:string[];
}
type Fetcher=(url:string,init?:RequestInit)=>Promise<Response>;
const number=(value:unknown)=>typeof value==='string'&&value.trim()!==''?Number(value):typeof value==='number'?value:NaN;
const valid=(value:number)=>Number.isFinite(value)&&value>=0;

/**
 * Public, read-only Binance USDⓈ-M perpetual metrics.
 * Kline taker volume timestamps are candle opens; OI statistics timestamps
 * are documented as period ends. Those distinct semantics are preserved.
 */
export function createPerpetualMetricsReader(fetcher:Fetcher=(url,init)=>fetch(url,init),now:()=>number=Date.now){
  return async function getPerpetualMetrics(params:URLSearchParams):Promise<PerpetualMetrics>{
    const symbol=(params.get('symbol')??'').trim().toUpperCase();
    const interval=params.get('interval');
    if(!/^[A-Z0-9]{2,26}USDT$/.test(symbol)||!(interval==='5m'||interval==='15m'))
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

    const stepSeconds=interval==='5m'?300:900,nowSeconds=now()/1000;
    const uniqueFlow=new Map<number,PerpetualFlowSample>();
    for(const sample of flow){
      if(sample.time>nowSeconds+2||Math.abs(sample.time/stepSeconds-Math.round(sample.time/stepSeconds))>1e-6)continue;
      uniqueFlow.set(sample.time,sample);
    }
    flow.splice(0,flow.length,...[...uniqueFlow.values()].sort((a,b)=>a.time-b.time));
    const uniqueOi=new Map<number,OpenInterestSample>();
    for(const sample of openInterest){
      if(sample.time>nowSeconds+2||Math.abs(sample.time/stepSeconds-Math.round(sample.time/stepSeconds))>1e-6)continue;
      uniqueOi.set(sample.time,sample);
    }
    openInterest.splice(0,openInterest.length,...[...uniqueOi.values()].sort((a,b)=>a.time-b.time));
    const latestFlow=flow.at(-1),latestOi=openInterest.at(-1);
    if(latestFlow&&nowSeconds-(latestFlow.time+stepSeconds)>stepSeconds*2){
      flow.splice(0);warnings.push('Binance主动成交量样本已过期，已剔除，不参与能量评分。');
    }
    if(latestOi&&nowSeconds-latestOi.time>stepSeconds*2){
      openInterest.splice(0);warnings.push('Binance OI样本已过期，已剔除，不参与能量评分。');
    }

    let fundingRate:number|null=null,nextFundingTime:number|null=null,referencePrice:number|null=null,referencePriceAsOf:number|null=null;
    if(premium.status==='fulfilled'&&premium.value&&typeof premium.value==='object'){
      const r=premium.value as Record<string,unknown>,rate=number(r.lastFundingRate),next=number(r.nextFundingTime),price=number(r.markPrice),time=number(r.time);
      if(r.symbol===symbol&&Number.isFinite(rate)&&Number.isFinite(next)){
        fundingRate=rate;nextFundingTime=next;
      }else warnings.push('合约资金费率响应缺少匹配的交易对或有效字段。');
      if(r.symbol===symbol&&Number.isFinite(price)&&price>0&&Number.isFinite(time)&&time>0&&time<=now()+2000&&now()-time<=30000){referencePrice=price;referencePriceAsOf=time;}
      else warnings.push('Binance合约标记价格缺失或已过期；不用于入场区间确认。');
    }else warnings.push('Binance合约资金费率暂不可用。');

    const asOf=now();
    const ready=flow.length>0&&openInterest.length>=2&&fundingRate!==null;
    return {symbol,venue:'Binance USDⓈ-M',interval,status:ready?'ready':flow.length||openInterest.length||fundingRate!==null?'partial':'unavailable',
      asOf,flow,openInterest,fundingRate,nextFundingTime,...(referencePrice!==null?{referencePrice,referencePriceAsOf}:{}),warnings};
  };
}
export const getBinancePerpetualMetrics=createPerpetualMetricsReader();

type OkxEnvelope<T>={code?:string;msg?:string;data?:T[]};
function okxNumber(value:unknown):number {
  return typeof value==='string'&&value.trim()!==''?Number(value):typeof value==='number'?value:NaN;
}
function okxInstrument(symbol:string):string {
  const base=symbol.slice(0,-4);
  return base+'-USDT-SWAP';
}

/**
 * Public, read-only OKX USDT-SWAP metrics.
 * The Rubik contract statistics endpoints provide period-based taker volume
 * and OI history. Rows are only accepted on exact timestamp matches to confirmed
 * candle opens. OKX documents ts as a millisecond timestamp but does not specify
 * its candle-boundary semantics, so OI timestamps remain unknown and are never
 * shifted to candle close or used in energy scoring until live validation.
 */
export function createOkxPerpetualMetricsReader(fetcher:Fetcher=(url,init)=>fetch(url,init),now:()=>number=Date.now) {
  return async function getOkxPerpetualMetrics(params:URLSearchParams):Promise<PerpetualMetrics> {
    const symbol=(params.get('symbol')??'').trim().toUpperCase();
    const interval=params.get('interval');
    if(!/^[A-Z0-9]{2,26}USDT$/.test(symbol)||!(interval==='5m'||interval==='15m'))
      throw new RangeError('OKX合约行情只支持有效的USDT永续交易对及5m/15m周期。');
    const instId=okxInstrument(symbol),warnings:string[]=[];
    const request=async<T>(path:string):Promise<T[]>=>{
      const response=await fetcher('https://openapi.okx.com'+path,{method:'GET',credentials:'omit',redirect:'error',
        signal:AbortSignal.timeout(7000),headers:{Accept:'application/json'}});
      if(!response.ok)throw new Error('HTTP '+response.status);
      const payload=await response.json() as OkxEnvelope<T>;
      if(payload.code!=='0'||!Array.isArray(payload.data))throw new Error('OKX '+(payload.code??'invalid')+' '+(payload.msg??'invalid response'));
      return payload.data;
    };
    const common={instId,period:interval,limit:'100'};
    const [candles,taker,oi,funding,ticker]=await Promise.allSettled([
      request<string[]>('/api/v5/market/candles?'+new URLSearchParams({instId,bar:interval,limit:'100'})),
      request<string[]>('/api/v5/rubik/stat/taker-volume-contract?'+new URLSearchParams({...common,unit:'0'})),
      request<string[]>('/api/v5/rubik/stat/contracts/open-interest-history?'+new URLSearchParams(common)),
      request<Record<string,unknown>>('/api/v5/public/funding-rate?'+new URLSearchParams({instId})),
      request<Record<string,unknown>>('/api/v5/market/ticker?'+new URLSearchParams({instId})),
    ]);
    const confirmed=new Set<number>();
    if(candles.status==='fulfilled'){
      for(const row of candles.value){
        if(!Array.isArray(row)||row.length<9||row[8]!=='1')continue;
        const time=okxNumber(row[0]);
        const stepMs=interval==='5m'?300000:900000;
        if(Number.isFinite(time)&&time>0&&time<=now()&&time%stepMs===0)confirmed.add(time);
      }
      if(!confirmed.size)warnings.push('OKX未返回confirm=1的已收盘合约K线。');
    }else warnings.push('OKX合约K线暂不可用。');

    const flow:PerpetualFlowSample[]=[];
    if(taker.status==='fulfilled'){
      const seen=new Set<number>();
      for(const row of taker.value){
        if(!Array.isArray(row)||row.length<3)continue;
        const time=okxNumber(row[0]),sell=okxNumber(row[1]),buy=okxNumber(row[2]);
        if(!Number.isFinite(time)||!confirmed.has(time)||seen.has(time)||!valid(sell)||!valid(buy))continue;
        seen.add(time);
        flow.push({time:time/1000,takerBuyBase:buy,takerSellBase:sell});
      }
      flow.sort((a,b)=>a.time-b.time);
      if(flow.length<5)warnings.push('OKX主动买卖量与已收盘K线精确对齐的样本不足5根，订单流证据不完整。');
    }else warnings.push('OKX合约主动买卖量历史暂不可用。');

    const openInterest:OpenInterestSample[]=[];
    if(oi.status==='fulfilled'){
      const seen=new Set<number>();
      for(const row of oi.value){
        if(!Array.isArray(row)||row.length<4)continue;
        const time=okxNumber(row[0]),value=okxNumber(row[3]);
        if(!Number.isFinite(time)||!confirmed.has(time)||seen.has(time)||!Number.isFinite(value)||value<=0)continue;
        seen.add(time);
        // Exact candle-open equality is a useful data-integrity filter, but the
        // public docs do not define Rubik ts as an open or close timestamp.
        // Preserve the source time and mark it unknown: energy scoring rejects it.
        openInterest.push({time:time/1000,openInterestUsd:value,timestampBasis:'unknown'});
      }
      openInterest.sort((a,b)=>a.time-b.time);
      if(openInterest.length<2)warnings.push('OKX历史OI未与至少两根已收盘K线精确对齐，OI不参与评分。');
      else warnings.push('OKX官方未明确Rubik OI时间戳对应K线开盘或收盘；暂标记为未知，不参与能量评分，需真实接口样本核验。');
    }else warnings.push('OKX合约OI历史暂不可用。');

    const stepSeconds=interval==='5m'?300:900,nowSeconds=now()/1000;
    const uniqueFlow=new Map<number,PerpetualFlowSample>();
    for(const sample of flow){
      if(sample.time>nowSeconds+2||Math.abs(sample.time/stepSeconds-Math.round(sample.time/stepSeconds))>1e-6)continue;
      uniqueFlow.set(sample.time,sample);
    }
    flow.splice(0,flow.length,...[...uniqueFlow.values()].sort((a,b)=>a.time-b.time));
    const uniqueOi=new Map<number,OpenInterestSample>();
    for(const sample of openInterest){
      if(sample.time>nowSeconds+2||Math.abs(sample.time/stepSeconds-Math.round(sample.time/stepSeconds))>1e-6)continue;
      uniqueOi.set(sample.time,sample);
    }
    openInterest.splice(0,openInterest.length,...[...uniqueOi.values()].sort((a,b)=>a.time-b.time));
    const latestFlow=flow.at(-1),latestOi=openInterest.at(-1);
    if(latestFlow&&nowSeconds-(latestFlow.time+stepSeconds)>stepSeconds*2){
      flow.splice(0);warnings.push('OKX主动成交量样本已过期，已剔除，不参与能量评分。');
    }
    if(latestOi&&nowSeconds-latestOi.time>stepSeconds*2){
      openInterest.splice(0);warnings.push('OKX OI样本已过期，已剔除，不参与能量评分。');
    }

    let fundingRate:number|null=null,nextFundingTime:number|null=null,referencePrice:number|null=null,referencePriceAsOf:number|null=null;
    if(ticker.status==='fulfilled'){
      const row=ticker.value.find(item=>item.instId===instId),price=row?okxNumber(row.last):NaN,time=row?okxNumber(row.ts):NaN;
      if(row&&Number.isFinite(price)&&price>0&&Number.isFinite(time)&&time>0&&time<=now()+2000&&now()-time<=30000){referencePrice=price;referencePriceAsOf=time;}
      else warnings.push('OKX最新成交价缺失或已过期；不用于入场区间确认。');
    }else warnings.push('OKX最新成交价暂不可用；不用于入场区间确认。');
    if(funding.status==='fulfilled'){
      const row=funding.value.find(item=>item.instId===instId);
      // fundingRate is the forecast for the upcoming settlement. Use
      // settFundingRate to match Binance lastFundingRate semantics instead.
      const rate=row?okxNumber(row.settFundingRate):NaN,next=row?okxNumber(row.nextFundingTime):NaN;
      if(row&&Number.isFinite(rate)&&Number.isFinite(next)){fundingRate=rate;nextFundingTime=next;}
      else warnings.push('OKX未返回匹配交易对的有效settFundingRate；预测费率不替代已结算费率。');
    }else warnings.push('OKX合约资金费率暂不可用。');
    const verifiedOi=openInterest.filter(point=>point.timestampBasis!=='unknown').length;
    const asOf=now(),ready=flow.length>=5&&verifiedOi>=2&&fundingRate!==null;
    return {symbol,venue:'OKX USDT-SWAP',interval,status:ready?'ready':flow.length||openInterest.length||fundingRate!==null?'partial':'unavailable',
      asOf,flow,openInterest,fundingRate,nextFundingTime,...(referencePrice!==null?{referencePrice,referencePriceAsOf}:{}),warnings};
  };
}
export const getOkxPerpetualMetrics=createOkxPerpetualMetricsReader();
export async function getPerpetualMetrics(params:URLSearchParams):Promise<PerpetualMetrics> {
  const venue=(params.get('venue')??'binance').trim().toLowerCase();
  if(venue==='okx')return getOkxPerpetualMetrics(params);
  if(venue!=='binance')throw new RangeError('合约行情交易所仅支持binance或okx。');
  return getBinancePerpetualMetrics(params);
}
