import type { Candle } from './market-types.ts';

export interface TechnicalIndicatorPoint {
  time:number;
  ema9:number|null;
  ema21:number|null;
  ema55:number|null;
  bollinger:{middle:number;upper:number;lower:number}|null;
  rsi14:number|null;
  atr14:number|null;
  relativeVolume:number|null;
}
export interface TechnicalIndicatorResult {
  status:'ready'|'insufficient'|'invalid';
  points:TechnicalIndicatorPoint[];
  latest:TechnicalIndicatorPoint|null;
  trend:'bullish'|'bearish'|'mixed'|'unknown';
  volumeState:'expanded'|'normal'|'contracted'|'unknown';
  warnings:string[];
}
const valid=(b:Candle)=>Number.isFinite(b.time)&&Number.isFinite(b.open)&&Number.isFinite(b.high)
  &&Number.isFinite(b.low)&&Number.isFinite(b.close)&&Number.isFinite(b.volume)
  &&b.open>0&&b.close>0&&b.high>=Math.max(b.open,b.close,b.low)&&b.low<=Math.min(b.open,b.close)&&b.volume>=0;
function emaSeries(values:number[],period:number):(number|null)[]{
  const out:(number|null)[]=Array(values.length).fill(null);
  if(values.length<period)return out;
  const alpha=2/(period+1);
  let value=values.slice(0,period).reduce((a,b)=>a+b,0)/period;
  out[period-1]=value;
  for(let i=period;i<values.length;i++){value=values[i]*alpha+value*(1-alpha);out[i]=value;}
  return out;
}
function bollinger(values:number[],period=20,multiplier=2):(TechnicalIndicatorPoint['bollinger'])[]{
  return values.map((_,i)=>{
    if(i+1<period)return null;
    const window=values.slice(i+1-period,i+1),middle=window.reduce((a,b)=>a+b,0)/period;
    const variance=window.reduce((sum,value)=>sum+(value-middle)**2,0)/period;
    const deviation=Math.sqrt(variance)*multiplier;
    return {middle,upper:middle+deviation,lower:middle-deviation};
  });
}
function rsiSeries(values:number[],period=14):(number|null)[]{
  const out:(number|null)[]=Array(values.length).fill(null);
  if(values.length<=period)return out;
  let gain=0,loss=0;
  for(let i=1;i<=period;i++){const change=values[i]-values[i-1];gain+=Math.max(0,change);loss+=Math.max(0,-change);}
  gain/=period;loss/=period;
  const calc=()=>loss===0?(gain===0?50:100):100-100/(1+gain/loss);
  out[period]=calc();
  for(let i=period+1;i<values.length;i++){
    const change=values[i]-values[i-1];
    gain=(gain*(period-1)+Math.max(0,change))/period;
    loss=(loss*(period-1)+Math.max(0,-change))/period;
    out[i]=calc();
  }
  return out;
}
function atrSeries(bars:Candle[],period=14):(number|null)[]{
  const out:(number|null)[]=Array(bars.length).fill(null),ranges:number[]=[];
  let average:number|null=null;
  for(let i=0;i<bars.length;i++){
    const previous=bars[i-1]?.close;
    const range=Math.max(bars[i].high-bars[i].low,previous===undefined?0:Math.abs(bars[i].high-previous),previous===undefined?0:Math.abs(bars[i].low-previous));
    ranges.push(range);
    if(i===period-1)average=ranges.reduce((a,b)=>a+b,0)/period;
    else if(i>=period&&average!==null)average=(average*(period-1)+range)/period;
    if(average!==null)out[i]=average;
  }
  return out;
}
/** Closed-candle technical overlays. Forming candles are excluded; no missing feed is treated as zero. */
export function calculateTechnicalIndicators(input:Candle[],options:{strictContinuity?:boolean}={strictContinuity:true}):TechnicalIndicatorResult{
  const warnings:string[]=[];
  const completed=input.filter(b=>b.closed!==false);
  if(completed.some(b=>!valid(b)))return {status:'invalid',points:[],latest:null,trend:'unknown',volumeState:'unknown',warnings:['存在无效已完成K线，技术指标未计算。']};
  const bars=completed.slice().sort((a,b)=>a.time-b.time);
  if(new Set(bars.map(b=>b.time)).size!==bars.length)return {status:'invalid',points:[],latest:null,trend:'unknown',volumeState:'unknown',warnings:['K线时间戳重复，技术指标未计算。']};
  if(bars.length<55)return {status:'insufficient',points:[],latest:null,trend:'unknown',volumeState:'unknown',warnings:['至少需要55根已完成K线才能同时计算EMA55。']};
  const steps=bars.slice(1).map((b,i)=>b.time-bars[i].time);
  const sorted=[...steps].sort((a,b)=>a-b),median=sorted[Math.floor(sorted.length/2)];
  if(!(median>0)||(options.strictContinuity!==false&&steps.some(step=>step!==median)))return {status:'invalid',points:[],latest:null,trend:'unknown',volumeState:'unknown',warnings:['K线存在时间缺口，避免跨缺口计算指标。']};
  const closes=bars.map(b=>b.close),ema9=emaSeries(closes,9),ema21=emaSeries(closes,21),ema55=emaSeries(closes,55);
  const bb=bollinger(closes),rsi=rsiSeries(closes),atr=atrSeries(bars);
  const points=bars.map((bar,i)=>{
    const baseline=bars.slice(Math.max(0,i-20),i);
    const average=baseline.length===20?baseline.reduce((sum,b)=>sum+b.volume,0)/20:null;
    return {time:bar.time,ema9:ema9[i],ema21:ema21[i],ema55:ema55[i],bollinger:bb[i],rsi14:rsi[i],atr14:atr[i],relativeVolume:average&&average>0?bar.volume/average:null};
  });
  const latest=points.at(-1)!;
  const trend=latest.ema9!==null&&latest.ema21!==null&&latest.ema55!==null
    ?latest.ema9>latest.ema21&&latest.ema21>latest.ema55?'bullish'
    :latest.ema9<latest.ema21&&latest.ema21<latest.ema55?'bearish':'mixed':'unknown';
  const volumeState=latest.relativeVolume===null?'unknown':latest.relativeVolume>=1.5?'expanded':latest.relativeVolume<=0.7?'contracted':'normal';
  if(latest.relativeVolume===null)warnings.push('成交量基准不足或为零，未判断量能。');
  return {status:'ready',points,latest,trend,volumeState,warnings};
}
