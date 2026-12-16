import type {OpenInterestPoint} from './perpetual-positioning.ts';
import type {LongShortPoint} from './perpetual-long-short-feed.ts';

export type OiRatioRelationState =
 'oi_expanding_ratio_rising'|'oi_expanding_ratio_falling'|
 'oi_contracting_ratio_rising'|'oi_contracting_ratio_falling'|
 'oi_expanding_ratio_flat'|'oi_contracting_ratio_flat'|'mixed_or_flat'|'unavailable';
export interface OiRatioRelationResult {
 state:OiRatioRelationState;venue:'Binance'|'OKX'|null;instrumentId:string|null;series:LongShortPoint['series']|null;
 samples:number;oiChangePct:number|null;ratioChangePct:number|null;firstPeriodTime:number|null;lastPeriodTime:number|null;reason:string;
}
const finite=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value);
const empty=(reason:string):OiRatioRelationResult=>({state:'unavailable',venue:null,instrumentId:null,series:null,samples:0,oiChangePct:null,ratioChangePct:null,firstPeriodTime:null,lastPeriodTime:null,reason});

/**
 * Descriptive co-movement of perpetual USD OI and a single long/short ratio series.
 * Only Binance's documented period-end timestamps are currently eligible.
 * This is not a price-direction signal: OI is paired position stock and account
 * ratio is a population statistic, not capital flow.
 */
export function evaluateOiRatioRelation(
 oiPoints:readonly OpenInterestPoint[],ratioPoints:readonly LongShortPoint[],
 options:{venue:'Binance'|'OKX';instrumentId:string;series:LongShortPoint['series'];asOf:number;expectedIntervalSeconds:number;latestRatioAgeSeconds:number|null;ratioStale:boolean;lookback?:number;minOiChangePct?:number;minRatioChangePct?:number}
):OiRatioRelationResult {
 const lookback=options.lookback??6,oiThreshold=options.minOiChangePct??0.5,ratioThreshold=options.minRatioChangePct??2;
 if(!Array.isArray(oiPoints)||!Array.isArray(ratioPoints)||!['Binance','OKX'].includes(options.venue)||
  !options.instrumentId.trim()||!Number.isSafeInteger(options.asOf)||options.asOf<=0||
  !Number.isSafeInteger(options.expectedIntervalSeconds)||options.expectedIntervalSeconds<=0||
  !Number.isSafeInteger(lookback)||lookback<3||lookback>100||
  !finite(oiThreshold)||oiThreshold<0||!finite(ratioThreshold)||ratioThreshold<0)
  return empty('OI/多空比联动分析参数无效。');
 if(options.venue!=='Binance')
  return empty('OKX 多空比周期边界语义尚未确认，暂不与 OI 时间戳配对。');
 if(options.ratioStale||options.latestRatioAgeSeconds===null||!finite(options.latestRatioAgeSeconds)||options.latestRatioAgeSeconds<0||
  options.latestRatioAgeSeconds>options.expectedIntervalSeconds*2)
  return empty('多空比数据过期或缺少时效信息。');
 const oi=oiPoints.filter(p=>p?.venue===options.venue&&p.instrumentId===options.instrumentId);
 const ratio=ratioPoints.filter(p=>p?.venue===options.venue&&p.instrumentId===options.instrumentId&&p.series===options.series);
 if(oi.length!==oiPoints.length||ratio.length!==ratioPoints.length)
  return empty('输入包含混合交易所、合约或多空比统计口径。');
 if(oi.some(p=>p.timestampBasis!=='candle_close'||!finite(p.periodTime)||!Number.isSafeInteger(p.periodTime)||p.periodTime<=0||p.periodTime>options.asOf||!finite(p.oiUsd)||p.oiUsd<=0)||
  ratio.some(p=>p.timestampBasis!=='period_end'||!finite(p.periodTime)||!Number.isSafeInteger(p.periodTime)||p.periodTime<=0||p.periodTime>options.asOf||!finite(p.ratio)||p.ratio<=0))
  return empty('OI 或多空比时间语义/数值未经验证；拒绝联动。');
 for(let i=1;i<oi.length;i++)if(oi[i].periodTime<=oi[i-1].periodTime)return empty('OI 时间戳重复或乱序。');
 for(let i=1;i<ratio.length;i++)if(ratio[i].periodTime<=ratio[i-1].periodTime)return empty('多空比时间戳重复或乱序。');
 const a=oi.slice(-lookback),b=ratio.slice(-lookback);
 if(a.length<lookback||b.length<lookback)return empty(`同步样本不足：OI 与多空比各需至少 ${lookback} 条。`);
 for(let i=1;i<lookback;i++){
  if(a[i].periodTime-a[i-1].periodTime!==options.expectedIntervalSeconds||
   b[i].periodTime-b[i-1].periodTime!==options.expectedIntervalSeconds)
   return empty('OI 或多空比分析窗口存在周期缺口；拒绝跳过缺口配对。');
  if(a[i].periodTime!==b[i].periodTime)return empty('OI 与多空比时间戳未逐条精确匹配；拒绝近似对齐。');
 }
 const lastTime=a.at(-1)!.periodTime;
 if(options.asOf-lastTime>options.expectedIntervalSeconds*2)return empty('OI/多空比最新共同样本已过期。');
 const oiChangePct=(a.at(-1)!.oiUsd/a[0].oiUsd-1)*100;
 const ratioChangePct=(b.at(-1)!.ratio/b[0].ratio-1)*100;
 if(!finite(oiChangePct)||!finite(ratioChangePct))return empty('OI 或多空比变化计算异常。');
 const oiUp=oiChangePct>=oiThreshold,oiDown=oiChangePct<=-oiThreshold;
 const ratioUp=ratioChangePct>=ratioThreshold,ratioDown=ratioChangePct<=-ratioThreshold;
 let state:OiRatioRelationState='mixed_or_flat',reason='OI 或账户多空比变化未超过研究阈值。';
 if(oiUp&&ratioUp){state='oi_expanding_ratio_rising';reason='OI 与全市场账户多空比同步上升：仓位存量扩张，同时账户比例向多头侧移动；不能据此判断净多头资金或价格方向。';}
 else if(oiUp&&ratioDown){state='oi_expanding_ratio_falling';reason='OI 上升而账户多空比下降：仓位存量扩张，但账户比例向空头侧移动；不能据此判断净空头资金。';}
 else if(oiDown&&ratioUp){state='oi_contracting_ratio_rising';reason='OI 下降而账户多空比上升：仓位存量收缩，账户比例向多头侧移动；不代表新多头资金流入。';}
 else if(oiDown&&ratioDown){state='oi_contracting_ratio_falling';reason='OI 与账户多空比同步下降：仓位存量收缩，账户比例向空头侧移动；不代表净空头资金流入。';}
 else if(oiUp){state='oi_expanding_ratio_flat';reason='OI 扩张，但账户多空比变化较小；两者没有明显同步方向。';}
 else if(oiDown){state='oi_contracting_ratio_flat';reason='OI 收缩，但账户多空比变化较小；两者没有明显同步方向。';}
 return {state,venue:options.venue,instrumentId:options.instrumentId,series:options.series,samples:lookback,oiChangePct,ratioChangePct,firstPeriodTime:a[0].periodTime,lastPeriodTime:lastTime,reason};
}
