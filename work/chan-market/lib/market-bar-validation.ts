import type { Candle, MarketData } from './market-types.ts';
import { candleAvailableAt } from './timeframe-context.ts';

const positive = (n: number) => Number.isFinite(n) && n > 0;

/** Reject malformed history rather than silently repairing it into profitable events. */
export function validationClosedBars(data:MarketData):Candle[] {
  const capturedAt=Date.parse(data.asOf)/1000;
  if(!Number.isFinite(capturedAt))throw new Error('A saved source capture timestamp is required.');
  const closed:Candle[]=[];let tail=false,last=-Infinity;
  for(const b of data.candles) {
    const priceValid=data.instrument.market==='commodity'?Number.isFinite:positive;
    if(!positive(b.time)||b.time<=last||![b.open,b.high,b.low,b.close].every(priceValid)||b.high<Math.max(b.open,b.close)||b.low>Math.min(b.open,b.close)||!Number.isFinite(b.volume)||b.volume<0)throw new Error('Invalid or unordered source OHLCV.');
    last=b.time;
    const available=candleAvailableAt(b,data.instrument.market,data.interval,data.source);
    if(b.closed!==true||available>capturedAt){tail=true;continue;}
    if(tail)throw new Error('Unavailable or unfinished candle precedes an available closed candle.');
    if(b.low<=0)closed.length=0;
    else closed.push({...b});
  }
  return closed;
}
