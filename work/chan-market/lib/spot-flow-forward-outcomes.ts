import type {SpotFlowDivergenceCandidate,SpotFlowDivergenceRow} from './spot-flow-divergence.ts';
export type SpotForwardHorizon=60|180|300;
export interface SpotForwardRegimeOutcome {regime:'trend_up'|'trend_down'|'range'|'high_volatility'|'unknown';eligible:number;positive:number;meanReturnPct:number|null;meanNetReturnPct:number|null}
export interface SpotForwardOutcome {
 horizonSeconds:SpotForwardHorizon;eligible:number;pending:number;positive:number;
 meanReturnPct:number|null;meanNetReturnPct:number|null;roundTripCostBps:number|null;meanMfePct:number|null;meanMaePct:number|null;regimeBreakdown:SpotForwardRegimeOutcome[];
}
export interface SpotForwardOutcomeAssessment {
 state:'ready'|'insufficient'|'unavailable';events:number;
 horizons:SpotForwardOutcome[];minimumSampleCount:number;reason:string;
}
const HORIZONS:SpotForwardHorizon[]=[60,180,300];
const finite=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n);
/**
 * Measures sampled forward spot-price behavior after divergence candidates.
 * Uses only observations strictly later than each candidate timestamp. No interpolation.
 * Returns are raw spot-price changes, not net PnL or strategy performance.
 */
export function evaluateSpotFlowForwardOutcomes(
 rows:readonly SpotFlowDivergenceRow[],
 candidates:readonly SpotFlowDivergenceCandidate[],
 options:{symbol:string;source:'Binance'|'OKX';now:number;maxGapSeconds?:number;dedupeSeconds?:number;minSamplesForSummary?:number;costs?:{feeBpsPerSide:number;spreadBps:number;slippageBpsPerSide:number}}
):SpotForwardOutcomeAssessment {
 const maxGap=options.maxGapSeconds??15,dedupe=options.dedupeSeconds??60,minSamples=options.minSamplesForSummary??30;
 const empty=(state:SpotForwardOutcomeAssessment['state'],reason:string):SpotForwardOutcomeAssessment=>({
  state,events:0,minimumSampleCount:minSamples,horizons:HORIZONS.map(horizonSeconds=>({horizonSeconds,eligible:0,pending:0,positive:0,meanReturnPct:null,meanNetReturnPct:null,roundTripCostBps:null,meanMfePct:null,meanMaePct:null,regimeBreakdown:[]})),reason
 });
 const costs=options.costs;
 const validCosts=costs===undefined||(finite(costs.feeBpsPerSide)&&costs.feeBpsPerSide>=0&&finite(costs.spreadBps)&&costs.spreadBps>=0&&finite(costs.slippageBpsPerSide)&&costs.slippageBpsPerSide>=0);
 const roundTripCostBps=costs?2*costs.feeBpsPerSide+costs.spreadBps+2*costs.slippageBpsPerSide:null;
 if(!validCosts||!Array.isArray(rows)||!Array.isArray(candidates)||!finite(options.now)||options.now<=0||
  !options.symbol||!['Binance','OKX'].includes(options.source)||!finite(maxGap)||maxGap<=0||
  !finite(dedupe)||dedupe<0||!Number.isSafeInteger(minSamples)||minSamples<1||minSamples>10000)return empty('unavailable','前向验证参数无效。');
 if(rows.some(r=>!r||r.symbol!==options.symbol||r.source!==options.source||!finite(r.asOf)||r.asOf<=0||
  r.asOf>options.now||!r.lastTrade||!finite(r.lastTrade.time)||r.lastTrade.time<=0||r.lastTrade.time>r.asOf+1.5||!finite(r.lastTrade.price)||r.lastTrade.price<=0))
  return empty('unavailable','价格样本缺失、混合交易所或包含未来数据。');
 for(let i=1;i<rows.length;i++)if(rows[i].asOf<=rows[i-1].asOf||
  rows[i].asOf-rows[i-1].asOf>maxGap||rows[i].lastTrade!.time<rows[i-1].lastTrade!.time)
  return empty('unavailable','价格样本存在时间乱序或过大缺口；不插值。');
 if(rows.length<3)return empty('insufficient','连续价格样本不足。');
 const events=candidates.filter(c=>c&&finite(c.asOf)&&finite(c.price)&&c.price>0&&
  (c.direction==='bullish'||c.direction==='bearish')&&c.asOf<=options.now&&
  (c.regime===undefined||['trend_up','trend_down','range','high_volatility','unknown'].includes(c.regime)))
  .sort((a,b)=>a.asOf-b.asOf);
 if(events.length!==candidates.length)return empty('unavailable','背离候选包含无效时间、方向或入场参考价。');
 const unique:SpotFlowDivergenceCandidate[]=[];
 const lastByDirection=new Map<SpotFlowDivergenceCandidate['direction'],number>();
 for(const event of events){
  const priorTime=lastByDirection.get(event.direction);
  if(priorTime!==undefined&&event.asOf-priorTime<dedupe)continue;
  unique.push(event);lastByDirection.set(event.direction,event.asOf);
 }
 if(!unique.length)return empty('insufficient','没有可供前向验证的背离候选。');
 const results=HORIZONS.map(horizonSeconds=>{
  const returns:number[]=[],mfes:number[]=[],maes:number[]=[];let pending=0;
  const byRegime=new Map<SpotForwardRegimeOutcome['regime'],number[]>([['trend_up',[]],['trend_down',[]],['range',[]],['high_volatility',[]],['unknown',[]]]);
  for(const event of unique){
   const start=rows.findIndex(r=>r.asOf===event.asOf);
   if(start<0||Math.abs(rows[start].lastTrade!.price-event.price)>Math.max(1e-8,event.price*1e-8)){pending++;continue;}
   const target=event.asOf+horizonSeconds;
   const end=rows.findIndex((r,i)=>i>start&&r.asOf>=target);
   if(end<0){pending++;continue;}
   if(rows[end].asOf-target>maxGap){pending++;continue;}
   let continuous=true;
   for(let i=start+1;i<=end;i++)if(rows[i].asOf-rows[i-1].asOf>maxGap){continuous=false;break;}
   if(!continuous){pending++;continue;}
   const sign=event.direction==='bullish'?1:-1,entry=event.price;
   const segment=rows.slice(start,end+1).map(r=>r.lastTrade!.price);
   const terminal=(rows[end].lastTrade!.price/entry-1)*100*sign;
   const favorable=(event.direction==='bullish'?Math.max(...segment):entry-Math.min(...segment))/entry*100;
   const adverse=(event.direction==='bullish'?entry-Math.min(...segment):Math.max(...segment)-entry)/entry*100;
   returns.push(terminal);mfes.push(Math.max(0,favorable));maes.push(Math.max(0,adverse));
   const regime=event.regime??'unknown';byRegime.get(regime)?.push(terminal);
  }
  const mean=(v:number[])=>v.length?v.reduce((a,b)=>a+b,0)/v.length:null;
  const summaryReady=returns.length>=minSamples;
  const meanNet=!summaryReady||roundTripCostBps===null?null:mean(returns.map(value=>value-roundTripCostBps!/100));
  return {horizonSeconds,eligible:returns.length,pending,positive:returns.filter(v=>v>0).length,
   meanReturnPct:summaryReady?mean(returns):null,meanNetReturnPct:meanNet,roundTripCostBps,
   meanMfePct:summaryReady?mean(mfes):null,meanMaePct:summaryReady?mean(maes):null,
   regimeBreakdown:[...byRegime.entries()].map(([regime,values])=>({
    regime,eligible:values.length,positive:values.filter(value=>value>0).length,
    meanReturnPct:values.length>=minSamples?mean(values):null,
    meanNetReturnPct:values.length>=minSamples&&roundTripCostBps!==null?mean(values.map(value=>value-roundTripCostBps!/100)):null
   }))};
 });
 return {state:'ready',events:unique.length,minimumSampleCount:minSamples,horizons:results,
  reason:roundTripCostBps===null?`仅统计候选发生之后的连续采样价格；原始价格变化未扣成本，未配置费率/点差/滑点，净结果不可用。每个周期至少需要${minSamples}个有效事件才显示均值。`:`净变化按双边手续费、点差和双边滑点参数估算；每个周期至少需要${minSamples}个有效事件才显示均值，且未模拟成交、冲击成本或延迟。`};
}
