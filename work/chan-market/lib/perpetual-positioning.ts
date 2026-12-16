import type {Candle} from './market-types.ts';
export type PerpetualVenue='Binance'|'OKX';
export interface OpenInterestPoint {
 venue:PerpetualVenue;instrumentId:string;periodTime:number;timestampBasis:'candle_open'|'candle_close'|'unknown';oiUsd:number;
}
export type OpenInterestPriceState=
 'price_up_oi_up'|'price_up_oi_down'|'price_down_oi_up'|'price_down_oi_down'|'price_flat'|'unavailable';
export interface OpenInterestPriceContext {
 state:OpenInterestPriceState;venue:PerpetualVenue|null;instrumentId:string|null;
 samples:number;priceChangePct:number|null;oiChangePct:number|null;
 firstPeriodTime:number|null;lastPeriodTime:number|null;reason:string;
}
const finite=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value);
/**
 * Aligns same-venue perpetual OI USD observations to closed price candles.
 * This reports participation/position-stock expansion only; OI cannot identify
 * whether the matched long and short sides are net bullish or bearish.
 */
export function evaluateOpenInterestPriceContext(
 candles:readonly Candle[],points:readonly OpenInterestPoint[],
 options:{venue:PerpetualVenue;instrumentId:string;asOf:number;intervalSeconds:number;lookbackBars?:number;minPriceMovePct?:number;minOiMovePct?:number}
):OpenInterestPriceContext {
 const empty=(reason:string):OpenInterestPriceContext=>({state:'unavailable',venue:null,instrumentId:null,samples:0,
  priceChangePct:null,oiChangePct:null,firstPeriodTime:null,lastPeriodTime:null,reason});
 const lookback=options.lookbackBars??6,priceThreshold=options.minPriceMovePct??0.05,oiThreshold=options.minOiMovePct??0.5;
 if(!Array.isArray(candles)||!Array.isArray(points)||!['Binance','OKX'].includes(options.venue)||
  typeof options.instrumentId!=='string'||!options.instrumentId.trim()||!finite(options.asOf)||options.asOf<=0||
  !Number.isSafeInteger(options.intervalSeconds)||options.intervalSeconds<=0||!Number.isSafeInteger(lookback)||lookback<2||lookback>100||
  !finite(priceThreshold)||priceThreshold<0||!finite(oiThreshold)||oiThreshold<0)
  return empty('持仓量分析参数无效。');
 const bars:Candle[]=[];
 for(const candle of candles){
  if(!candle||candle.closed!==true||![candle.time,candle.open,candle.high,candle.low,candle.close,candle.volume].every(finite)||
   !Number.isSafeInteger(candle.time)||candle.time<=0||candle.time+options.intervalSeconds>options.asOf||candle.volume<0||
   Math.min(candle.open,candle.high,candle.low,candle.close)<=0||candle.high<Math.max(candle.open,candle.close)||
   candle.low>Math.min(candle.open,candle.close)||candle.high<candle.low)continue;
  if(bars.length&&candle.time<=bars.at(-1)!.time)return empty('闭合K线时间乱序或重复。');
  if(bars.length&&candle.time-bars.at(-1)!.time!==options.intervalSeconds)return empty('闭合K线存在周期缺口或周期不匹配。');
  bars.push(candle);
 }
 const latestBar=bars.at(-1);
 if(!latestBar||options.asOf-(latestBar.time+options.intervalSeconds)>options.intervalSeconds*2)
  return empty('最近一根已收盘价格K线已过期；拒绝输出OI/价格关系。');
 const matching=points.filter(point=>point&&point.venue===options.venue&&point.instrumentId===options.instrumentId);
 if(points.some(point=>!point||point.venue!==options.venue||point.instrumentId!==options.instrumentId))
  return empty('持仓量数据混合交易所或合约；拒绝合并。');
 for(let i=0;i<matching.length;i++){
  const point=matching[i];
  if(!finite(point.periodTime)||!Number.isSafeInteger(point.periodTime)||point.periodTime<=0||
   point.periodTime>options.asOf||!['candle_open','candle_close','unknown'].includes(point.timestampBasis)||!finite(point.oiUsd)||point.oiUsd<=0||
   (i>0&&point.periodTime<=matching[i-1].periodTime))return empty('持仓量数据包含未来、无效或乱序记录。');
 }
 const basis=matching[0]?.timestampBasis;
 if(!basis||basis==='unknown'||matching.some(point=>point.timestampBasis!==basis))return empty('OI 时间戳语义未确认或混合；拒绝与K线对齐。');
 const byTime=new Map(matching.map(point=>[point.periodTime,point]));
 const window=bars.slice(-lookback);
 if(window.length<2)return empty('闭合价格K线样本不足。');
 const aligned=window.map(bar=>{const timestamp=basis==='candle_close'?bar.time+options.intervalSeconds-1:bar.time;const point=byTime.get(timestamp);return point?{bar,point}:null;});
 if(aligned.some(item=>item===null))return empty('最近分析窗口存在缺失的持仓量周期；不跳过缺口拼接变化率。');
 const complete=aligned as {bar:Candle;point:OpenInterestPoint}[];
 const first=complete[0],last=complete.at(-1)!;
 const priceChangePct=(last.bar.close/first.bar.close-1)*100,oiChangePct=(last.point.oiUsd/first.point.oiUsd-1)*100;
 if(!finite(priceChangePct)||!finite(oiChangePct))return empty('价格或持仓量变化计算异常。');
 const priceUp=priceChangePct>=priceThreshold,priceDown=priceChangePct<=-priceThreshold,
  oiUp=oiChangePct>=oiThreshold,oiDown=oiChangePct<=-oiThreshold;
 let state:OpenInterestPriceState='price_flat',reason='价格或持仓量变化未超过研究阈值。';
 if(priceUp&&oiUp){state='price_up_oi_up';reason='价格上涨且未平仓量增加：参与度/仓位存量同步扩张，不代表净多头占优。';}
 else if(priceUp&&oiDown){state='price_up_oi_down';reason='价格上涨且未平仓量下降：上涨伴随仓位回撤/去杠杆，不代表新多头增加。';}
 else if(priceDown&&oiUp){state='price_down_oi_up';reason='价格下跌且未平仓量增加：参与度/仓位存量同步扩张，不代表净空头占优。';}
 else if(priceDown&&oiDown){state='price_down_oi_down';reason='价格下跌且未平仓量下降：下跌伴随仓位回撤/去杠杆。';}
 return {state,venue:options.venue,instrumentId:options.instrumentId,samples:complete.length,priceChangePct,oiChangePct,
  firstPeriodTime:first.point.periodTime,lastPeriodTime:last.point.periodTime,reason};
}
