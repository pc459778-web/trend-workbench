import type {SpotFlowDivergenceRow} from './spot-flow-divergence.ts';
export type SpotFlowRegime='trend_up'|'trend_down'|'range'|'high_volatility'|'unknown';
const finite=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n);
function windowStats(rows:readonly SpotFlowDivergenceRow[],start:number,end:number,maxGap:number,minPoints:number){
 const sample=rows.filter(row=>row.asOf>start&&row.asOf<=end);
 if(sample.length<minPoints||sample[0].asOf>start+10||sample.at(-1)!.asOf<end-10)return null;
 for(let i=1;i<sample.length;i++)if(sample[i].asOf-sample[i-1].asOf>maxGap)return null;
 const prices:number[]=sample.map(row=>row.lastTrade!.price);
 if(prices.some(price=>!finite(price)||price<=0))return null;
 const first=prices[0]!,last=prices.at(-1)!;
 const path=prices.slice(1).reduce((sum,price,i)=>sum+Math.abs(price-prices[i]!),0);
 const range=(Math.max(...prices)-Math.min(...prices))/first*100;
 const efficiency=path>0?Math.abs(last-first)/path:0;
 return {first,last,range,efficiency,movePct:(last/first-1)*100};
}
/**
 * Classifies the market regime at a candidate timestamp using only prior snapshots.
 * Requires 12 completed one-minute baseline windows plus the immediately preceding
 * one-minute window. Thresholds are exploratory and should be calibrated out of sample.
 */
export function classifySpotFlowRegime(
 rows:readonly SpotFlowDivergenceRow[],candidateIndex:number,
 options:{maxGapSeconds?:number;baselineWindows?:number;minPointsPerMinute?:number;highVolatilityRatio?:number;trendEfficiency?:number}={}
):SpotFlowRegime {
 const maxGap=options.maxGapSeconds??15,baselineWindows=options.baselineWindows??12,
  minPoints=options.minPointsPerMinute??9,highVolRatio=options.highVolatilityRatio??1.5,
  trendEfficiency=options.trendEfficiency??0.45;
 if(!Array.isArray(rows)||!Number.isSafeInteger(candidateIndex)||candidateIndex<0||candidateIndex>=rows.length||
  !finite(maxGap)||maxGap<=0||!Number.isSafeInteger(baselineWindows)||baselineWindows<3||
  !Number.isSafeInteger(minPoints)||minPoints<3||!finite(highVolRatio)||highVolRatio<=1||
  !finite(trendEfficiency)||trendEfficiency<=0||trendEfficiency>1)return 'unknown';
 const candidate=rows[candidateIndex];
 if(!candidate||!finite(candidate.asOf)||candidate.asOf<=0||!candidate.lastTrade||
  !finite(candidate.lastTrade.time)||candidate.lastTrade.time<=0||candidate.lastTrade.time>candidate.asOf+1.5||
  !finite(candidate.lastTrade.price)||candidate.lastTrade.price<=0)return 'unknown';
 for(let i=0;i<=candidateIndex;i++){
  const row=rows[i];
  if(!row||row.symbol!==candidate.symbol||row.source!==candidate.source||!finite(row.asOf)||row.asOf<=0||
   !row.lastTrade||!finite(row.lastTrade.time)||row.lastTrade.time<=0||row.lastTrade.time>row.asOf+1.5||
   !finite(row.lastTrade.price)||row.lastTrade.price<=0)return 'unknown';
  if(i>0&&(row.asOf<=rows[i-1].asOf||row.asOf-rows[i-1].asOf>maxGap||
   row.lastTrade.time<rows[i-1].lastTrade!.time))return 'unknown';
 }
 const current=windowStats(rows.slice(0,candidateIndex+1),candidate.asOf-60,candidate.asOf,maxGap,minPoints);
 if(!current)return 'unknown';
 const baseline:number[]=[];
 for(let i=1;i<=baselineWindows;i++){
  const end=candidate.asOf-60*i;
  const stats=windowStats(rows.slice(0,candidateIndex+1),end-60,end,maxGap,minPoints);
  if(!stats)return 'unknown';
  baseline.push(stats.range);
 }
 const sorted=[...baseline].sort((a,b)=>a-b),middle=Math.floor(sorted.length/2);
 const median=sorted.length%2?sorted[middle]:(sorted[middle-1]+sorted[middle])/2;
 if(current.range>0&&current.range>median*highVolRatio)return 'high_volatility';
 if(current.efficiency>=trendEfficiency&&Math.abs(current.movePct)>=median*0.25)
  return current.movePct>=0?'trend_up':'trend_down';
 return 'range';
}
