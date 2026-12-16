import type { Candle } from './market-types.ts';

export interface PriceZone {
  kind: 'support' | 'resistance';
  low: number;
  high: number;
  midpoint: number;
  touches: number;
  strength: number;
  lastTouchedAt: number;
}
export interface SupportResistanceMap {
  support: PriceZone | null;
  resistance: PriceZone | null;
  atr: number;
  asOf: number;
}

const valid = (bar:Candle) => Number.isFinite(bar.time) && Number.isFinite(bar.high)
  && Number.isFinite(bar.low) && Number.isFinite(bar.close) && bar.high >= bar.low
  && bar.close > 0;

/** Confirmed swing levels only; the two right-hand bars prevent look-ahead. */
export function detectSupportResistance(input:Candle[], options:{lookback?:number;pivotRadius?:number;clusterAtr?:number}={}):SupportResistanceMap|null {
  const bars=input.filter(bar=>bar.closed===true&&valid(bar)).slice().sort((a,b)=>a.time-b.time);
  const lookback=Math.max(30,Math.min(240,options.lookback??120));
  const radius=Math.max(2,Math.min(5,options.pivotRadius??2));
  const sample=bars.slice(-lookback);
  if(sample.length<Math.max(30,radius*2+15))return null;
  const ranges=sample.slice(1).map((bar,i)=>Math.max(bar.high-bar.low,Math.abs(bar.high-sample[i].close),Math.abs(bar.low-sample[i].close)));
  const atr=ranges.slice(-14).reduce((sum,value)=>sum+value,0)/Math.min(14,ranges.length);
  if(!Number.isFinite(atr)||atr<=0)return null;
  const current=sample.at(-1)!;
  const tolerance=atr*Math.max(0.15,Math.min(0.8,options.clusterAtr??0.35));
  const pivots:Array<{kind:'support'|'resistance';price:number;time:number}>=[];
  for(let i=radius;i<sample.length-radius;i++){
    const bar=sample[i],left=sample.slice(i-radius,i),right=sample.slice(i+1,i+radius+1);
    if(left.every(x=>bar.low<=x.low)&&right.every(x=>bar.low<x.low))pivots.push({kind:'support',price:bar.low,time:bar.time});
    if(left.every(x=>bar.high>=x.high)&&right.every(x=>bar.high>x.high))pivots.push({kind:'resistance',price:bar.high,time:bar.time});
  }
  const build=(kind:'support'|'resistance'):PriceZone|null=>{
    const relevant=pivots.filter(p=>p.kind===kind&&(kind==='support'?p.price<current.close:p.price>current.close));
    const clusters:Array<{prices:number[];times:number[]}>=[];
    for(const pivot of relevant){
      let cluster=clusters.find(item=>Math.abs(item.prices.reduce((a,b)=>a+b,0)/item.prices.length-pivot.price)<=tolerance);
      if(!cluster){cluster={prices:[],times:[]};clusters.push(cluster);}
      cluster.prices.push(pivot.price);cluster.times.push(pivot.time);
    }
    const qualified=clusters.filter(cluster=>cluster.prices.length>=2)
      .map(cluster=>{
        const low=Math.min(...cluster.prices),high=Math.max(...cluster.prices);
        const midpoint=cluster.prices.reduce((a,b)=>a+b,0)/cluster.prices.length;
        const lastTouchedAt=Math.max(...cluster.times);
        const recency=Math.max(0,1-(current.time-lastTouchedAt)/(lookback*(sample[1].time-sample[0].time||1)));
        return {kind,low,high,midpoint,touches:cluster.prices.length,strength:Math.min(100,cluster.prices.length*20+recency*20),lastTouchedAt};
      });
    return qualified.sort((a,b)=>Math.abs(a.midpoint-current.close)-Math.abs(b.midpoint-current.close))[0]??null;
  };
  return {support:build('support'),resistance:build('resistance'),atr,asOf:current.time};
}
