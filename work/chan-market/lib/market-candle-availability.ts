import type { Candle, Interval, Market } from './market-types.ts';
import { candleAvailableAt } from './timeframe-context.ts';

type CandleAvailabilityContext = { market: Market; interval: Interval; source: string };
const duration: Record<Interval, number> = {
  '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600,
  '4h': 14400, '1d': 86400, '1w': 604800, '1M': 2678400,
};

export function marketSnapshotCutoff(capturedAt: string, nowMs = Date.now()): number {
  const instant = Math.min(Date.parse(capturedAt), nowMs);
  return Number.isFinite(instant) ? instant / 1000 : 0;
}

function availableAt(bar: Candle, context: CandleAvailabilityContext): number {
  if (!Number.isFinite(bar.time) || !Number.isFinite(new Date(bar.time * 1000).getTime())) return Infinity;
  if (bar.closed !== false) return candleAvailableAt(bar, context.market, context.interval, context.source);
  const endLabel = ['1m', '5m', '15m', '30m', '1h'].includes(context.interval)
    && (context.market === 'cn' || context.market === 'us' && /东方财富|Eastmoney|周期结束/i.test(context.source));
  return endLabel ? bar.time - duration[context.interval] : bar.time;
}

/** Select only bars observable at the frozen market snapshot cutoff. */
export function availableMarketCandles(
  candles: Candle[],
  context: CandleAvailabilityContext,
  asOf: number,
): Candle[] {
  return Number.isFinite(asOf) ? candles.filter(bar => availableAt(bar, context) <= asOf) : [];
}
