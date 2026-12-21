// Runtime mirror of lib/market-regime.ts. Keep formulas and defaults in sync.
export const MARKET_REGIME_DEFAULTS = Object.freeze({
  period: 14, rangeAdxBelow: 20, trendAdxAtLeast: 25,
  absoluteVolatileAtrPct: 5, relativeVolatileAtrPct: 2,
  volatilePercentileAtLeast: 95, volatilityLookback: 252, minVolatilitySamples: 60,
});

function closedHistory(candles, cutoff) {
  const bars = [];
  for (const candle of candles) {
    if (!candle || candle.closed === false ||
      ![candle.time,candle.open,candle.high,candle.low,candle.close,candle.volume].every(Number.isFinite) ||
      !Number.isInteger(candle.time) || candle.time <= 0 || candle.time > cutoff ||
      candle.time <= (bars.at(-1)?.time ?? 0) || candle.volume < 0 ||
      Math.min(candle.open,candle.high,candle.low,candle.close) <= 0 ||
      candle.high < Math.max(candle.open,candle.close) ||
      candle.low > Math.min(candle.open,candle.close) || candle.high < candle.low) continue;
    bars.push(candle);
  }
  return bars;
}
function priorPercentile(value, history) {
  if (history.length < MARKET_REGIME_DEFAULTS.minVolatilitySamples) return null;
  const tolerance = 1e-10 * Math.max(1,Math.abs(value));
  let smaller=0,equal=0;
  for (const previous of history) {
    if (Math.abs(previous-value) <= tolerance) equal++;
    else if (previous < value) smaller++;
  }
  return 100*(smaller+equal/2)/history.length;
}
const atLeast=(value,threshold)=>value>=threshold ||
  threshold-value<=Number.EPSILON*Math.max(1,threshold)*16;

/** Closed-candle-only Wilder ADX14/DI and ATR14; timestamps are Unix seconds. */
export function evaluateMarketRegime(candles, options={}) {
  const cutoff=Number.isFinite(options.asOf)?options.asOf:Date.now()/1000;
  const bars=closedHistory(candles,cutoff);
  const result={version:'wilder-adx14-v1',status:'insufficient',state:'transition',direction:'neutral',
    adx:null,plusDI:null,minusDI:null,atrPct:null,volatilityPercentile:null,
    volatilitySamples:0,samples:bars.length,asOf:bars.at(-1)?.time??0};
  const period=MARKET_REGIME_DEFAULTS.period,decay=(period-1)/period;
  let smoothedTR=0,smoothedPlusDM=0,smoothedMinusDM=0,atr=0,dxSeed=0,adx=null;
  const priorAtr=[];
  for(let i=1;i<bars.length;i++){
    const previous=bars[i-1],current=bars[i];
    const tr=Math.max(current.high-current.low,Math.abs(current.high-previous.close),Math.abs(current.low-previous.close));
    const up=current.high-previous.high,down=previous.low-current.low;
    const plusDM=up>down&&up>0?up:0,minusDM=down>up&&down>0?down:0;
    if(i<period){smoothedTR+=tr/period;smoothedPlusDM+=plusDM/period;smoothedMinusDM+=minusDM/period;}
    else{
      smoothedTR=smoothedTR*decay+tr/period;
      smoothedPlusDM=smoothedPlusDM*decay+plusDM/period;
      smoothedMinusDM=smoothedMinusDM*decay+minusDM/period;
      const plusDI=smoothedTR>0?100*(smoothedPlusDM/smoothedTR):0;
      const minusDI=smoothedTR>0?100*(smoothedMinusDM/smoothedTR):0;
      const sumDI=plusDI+minusDI,dx=sumDI>0?100*Math.abs(plusDI-minusDI)/sumDI:0;
      result.plusDI=plusDI;result.minusDI=minusDI;
      if(i<=2*period-1){dxSeed+=dx/period;if(i===2*period-1)adx=dxSeed;}
      else adx=adx*decay+dx/period;
    }
    if(i<=period)atr+=tr/period;else atr=atr*decay+tr/period;
    if(i>=period){
      const percentage=atr/current.close*100,atrPct=Number.isFinite(percentage)?percentage:null;
      result.atrPct=atrPct;
      if(i===bars.length-1){result.volatilitySamples=priorAtr.length;result.volatilityPercentile=atrPct===null?null:priorPercentile(atrPct,priorAtr);}
      if(atrPct!==null){priorAtr.push(atrPct);if(priorAtr.length>MARKET_REGIME_DEFAULTS.volatilityLookback)priorAtr.shift();}
    }
  }
  if(adx===null||!Number.isFinite(adx)||result.atrPct===null)return result;
  result.adx=Math.min(100,Math.max(0,adx));result.status='ready';
  const extreme=atLeast(result.atrPct,MARKET_REGIME_DEFAULTS.absoluteVolatileAtrPct)||
    (atLeast(result.atrPct,MARKET_REGIME_DEFAULTS.relativeVolatileAtrPct)&&
      result.volatilityPercentile!==null&&atLeast(result.volatilityPercentile,MARKET_REGIME_DEFAULTS.volatilePercentileAtLeast));
  if(extreme)result.state='volatile';
  else if(atLeast(result.adx,MARKET_REGIME_DEFAULTS.trendAdxAtLeast)){
    result.state='trend';
    result.direction=result.plusDI>result.minusDI?'long':result.minusDI>result.plusDI?'short':'neutral';
  }else result.state=!atLeast(result.adx,MARKET_REGIME_DEFAULTS.rangeAdxBelow)?'range':'transition';
  return result;
}
