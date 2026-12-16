export type MonitorDirection = 'long' | 'short' | 'neutral';

export function isConfirmedCloseTrigger(input: {
  direction: MonitorDirection;
  priorClose: number;
  lastClose: number;
  triggerPrice: number;
  zoneLow: number;
  zoneHigh: number;
}): boolean {
  const { direction, priorClose, lastClose, triggerPrice, zoneLow, zoneHigh } = input;
  if (![priorClose,lastClose,triggerPrice,zoneLow,zoneHigh].every(Number.isFinite)) return false;
  if (direction === 'neutral' || zoneLow > zoneHigh) return false;
  const crossed = direction === 'long'
    ? priorClose < triggerPrice && lastClose >= triggerPrice
    : priorClose > triggerPrice && lastClose <= triggerPrice;
  return crossed && lastClose >= zoneLow && lastClose <= zoneHigh;
}

export function isAlignedMonitorForecast(input: {
  status: string;
  mode: string;
  direction: MonitorDirection;
  assessment?: {
    status?: string;
    currentDirection?: string | null;
    higherDirection?: string | null;
    higherAsOf?: number | string | null;
    asOf?: number | string | null;
  } | null;
  structureAsOf?: number | string | null;
}): boolean {
  const a = input.assessment;
  return input.status === 'ready'
    && input.mode === 'structure'
    && input.direction !== 'neutral'
    && a?.status === 'aligned'
    && a.currentDirection === input.direction
    && a.higherDirection === input.direction
    && a.higherAsOf != null
    && a.asOf === input.structureAsOf;
}

export function cryptoMonitorNotificationId(parts: {
  symbol: string; interval: string; source: string; direction: string; candleTime: number; setupId: string;
}): string {
  return [parts.symbol,parts.interval,parts.source,parts.direction,parts.candleTime,parts.setupId].join('|');
}

export function latestTwoClosedCandles<T extends object>(candles: T[]): [T,T] | null {
  const closed = candles.filter(candle => !('closed' in candle) || (candle as {closed?: boolean}).closed !== false);
  if (closed.length < 2) return null;
  return [closed[closed.length - 2], closed[closed.length - 1]];
}
