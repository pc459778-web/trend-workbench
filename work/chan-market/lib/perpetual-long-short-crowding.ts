import type {LongShortPoint} from './perpetual-long-short-feed.ts';

export type LongShortCrowdingState='crowded_long'|'crowded_short'|'neutral'|'insufficient'|'unavailable';
export type LongShortRatioTrend='rising'|'falling'|'flat'|'unknown';
export interface LongShortCrowdingResult {
 state:LongShortCrowdingState;trend:LongShortRatioTrend;sampleCount:number;latestRatio:number|null;
 percentile:number|null;medianRatio:number|null;changePct:number|null;reason:string;
}
export interface LongShortCrowdingOptions {
 venue:'Binance'|'OKX';instrumentId:string;series:LongShortPoint['series'];
 expectedIntervalSeconds:number;latestAgeSeconds:number|null;stale:boolean;
 minSamples?:number;maxGapMultiplier?:number;asOf?:number;
}
const finite=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value);
function unavailable(state:'insufficient'|'unavailable',reason:string,sampleCount=0):LongShortCrowdingResult{
 return {state,trend:'unknown',sampleCount,latestRatio:null,percentile:null,medianRatio:null,changePct:null,reason};
}
function median(values:number[]):number{
 const sorted=[...values].sort((a,b)=>a-b),mid=Math.floor(sorted.length/2);
 return sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
}
/** Descriptive, within-instrument empirical crowding rank. It is not a directional trading signal. */
export function evaluateLongShortCrowding(points:readonly LongShortPoint[],options:LongShortCrowdingOptions):LongShortCrowdingResult{
 const minSamples=options.minSamples??100,maxGapMultiplier=options.maxGapMultiplier??2;
 if(!Number.isSafeInteger(minSamples)||minSamples<20||minSamples>500||!finite(options.expectedIntervalSeconds)||options.expectedIntervalSeconds<=0||!finite(maxGapMultiplier)||maxGapMultiplier<1||maxGapMultiplier>5)
  return unavailable('unavailable','多空拥挤度参数无效。');
 if(options.stale||options.latestAgeSeconds===null||!finite(options.latestAgeSeconds)||options.latestAgeSeconds>options.expectedIntervalSeconds*2)
  return unavailable('unavailable','最新多空比过期或缺少时效信息。');
 if(points.length<minSamples)return unavailable('insufficient',`有效样本不足：需要至少 ${minSamples} 条，当前 ${points.length} 条。`,points.length);
 const rows=points.slice(-minSamples);
 for(let i=0;i<rows.length;i++){
  const p=rows[i];
  if(p.venue!==options.venue||p.instrumentId!==options.instrumentId||p.series!==options.series||!finite(p.periodTime)||!finite(p.ratio)||p.ratio<=0)
   return unavailable('unavailable','多空比样本包含混合交易所、合约、统计口径或无效数值。',rows.length);
  if(i>0){
   const gap=p.periodTime-rows[i-1].periodTime;
   if(gap<=0||gap>options.expectedIntervalSeconds*maxGapMultiplier)
    return unavailable('unavailable','多空比历史时间乱序或存在过大缺口，不计算拥挤分位。',rows.length);
  }
  if(finite(options.asOf)&&p.periodTime>options.asOf)
   return unavailable('unavailable','多空比样本包含未来时间。',rows.length);
 }
 const baseline=rows.slice(0,-1).map(p=>p.ratio),latest=rows[rows.length-1].ratio;
 const percentile=100*baseline.filter(value=>value<=latest).length/baseline.length;
 const medianRatio=median(baseline);
 const comparison=rows[rows.length-7]?.ratio;
 const changePct=comparison&&comparison>0?(latest/comparison-1)*100:null;
 const trend:LongShortRatioTrend=changePct===null?'unknown':changePct>2?'rising':changePct< -2?'falling':'flat';
 const state:LongShortCrowdingState=percentile>=90?'crowded_long':percentile<=10?'crowded_short':'neutral';
 const label=state==='crowded_long'?'当前多头拥挤度处于自身历史高位':state==='crowded_short'?'当前空头拥挤度处于自身历史低位':'当前多空比处于自身历史常见区间';
 return {state,trend,sampleCount:rows.length,latestRatio:latest,percentile,medianRatio,changePct,reason:`${label}（历史分位 ${percentile.toFixed(1)}%）；该分位仅与同交易所、同合约、同统计口径的近期样本比较。`};
}
