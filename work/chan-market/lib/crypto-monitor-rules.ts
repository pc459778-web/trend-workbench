export type MonitorDirection = 'long' | 'short' | 'neutral';

export function isConfirmedCloseTrigger(input: {
  direction: MonitorDirection;
  priorClose: number;
  lastClose: number;
  lastHigh: number;
  lastLow: number;
  triggerPrice: number;
  triggerRule: 'close-above' | 'close-below' | 'touch-then-close-above' | 'touch-then-close-below';
  zoneLow: number;
  zoneHigh: number;
}): boolean {
  const { direction, priorClose, lastClose, lastHigh, lastLow, triggerPrice, zoneLow, zoneHigh, triggerRule } = input;
  if (![priorClose,lastClose,lastHigh,lastLow,triggerPrice,zoneLow,zoneHigh].every(value => Number.isFinite(value) && value > 0)) return false;
  if (lastHigh < Math.max(lastClose,lastLow) || lastLow > Math.min(lastClose,lastHigh)) return false;
  if ((direction !== 'long' && direction !== 'short') || zoneLow > zoneHigh) return false;
  if (triggerPrice < zoneLow || triggerPrice > zoneHigh) return false;
  if (triggerRule !== 'close-above' && triggerRule !== 'close-below' && triggerRule !== 'touch-then-close-above' && triggerRule !== 'touch-then-close-below') return false;
  const retest = triggerRule === 'touch-then-close-above' || triggerRule === 'touch-then-close-below';
  if (direction === 'long' && triggerRule && triggerRule !== 'close-above' && triggerRule !== 'touch-then-close-above') return false;
  if (direction === 'short' && triggerRule && triggerRule !== 'close-below' && triggerRule !== 'touch-then-close-below') return false;
  const confirmed = direction === 'long'
    ? (retest ? lastLow <= triggerPrice && lastClose >= triggerPrice : priorClose < triggerPrice && lastClose >= triggerPrice)
    : (retest ? lastHigh >= triggerPrice && lastClose <= triggerPrice : priorClose > triggerPrice && lastClose <= triggerPrice);
  return confirmed && lastClose >= zoneLow && lastClose <= zoneHigh;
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
  const higherAsOf = Number(a?.higherAsOf);
  const currentAsOf = Number(a?.asOf);
  return Number.isFinite(higherAsOf) && higherAsOf > 0
    && Number.isFinite(currentAsOf) && currentAsOf > 0
    && higherAsOf <= currentAsOf
    && input.status === 'ready'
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
  // Venue is intentionally excluded: a failover must not re-alert the same
  // symbol/interval/setup on the same closed candle merely because its source changed.
  return JSON.stringify([parts.symbol,parts.interval,parts.direction,parts.candleTime,parts.setupId]);
}

/** Keep only candles explicitly confirmed closed by the exchange adapter. */
export function onlyClosedMonitorCandles<T extends {closed?:boolean}>(candles:T[]):T[] {
  return candles.filter(candle=>candle.closed===true);
}

export function latestTwoClosedCandles<T extends object>(candles: T[]): [T,T] | null {
  // The crypto adapters explicitly classify every candle. Unknown closure
  // state is not sufficient evidence for an entry confirmation.
  const closed = candles.filter(candle => 'closed' in candle && (candle as {closed?: boolean}).closed === true);
  if (closed.length < 2) return null;
  return [closed[closed.length - 2], closed[closed.length - 1]];
}

/** Estimated ATR fallback targets are not sufficiently grounded for an automatic phone alert. */
export function hasStructuralTargets(targets: Array<{price:number;estimated:boolean}> | null | undefined): boolean {
  return !!targets && targets.length >= 2 && targets.slice(0,2).every(target => target.estimated === false && Number.isFinite(target.price) && target.price > 0);
}

/** Return first-target reward/risk only when stop and targets are on the correct side. */
export function monitorRiskReward(input: {
  direction: MonitorDirection;
  entry: number;
  stop: number;
  target1: number;
  target2: number;
}): number | null {
  const { direction, entry, stop, target1, target2 } = input;
  if (direction === 'neutral' || ![entry,stop,target1,target2].every(value => Number.isFinite(value) && value > 0)) return null;
  if (direction === 'long') {
    if (!(stop < entry && target1 > entry && target2 > target1)) return null;
  } else if (!(stop > entry && target1 < entry && target2 < target1)) return null;
  const risk = Math.abs(entry - stop);
  const reward = Math.abs(target1 - entry);
  const ratio = reward / risk;
  return Number.isFinite(ratio) && risk > 0 && ratio > 0 ? ratio : null;
}


/** Reject a confirmed candle if it is too old to be a timely alert. */
export function isRecentClosedCandle(input: {
  candleOpenTime: number;
  nowMs: number;
  intervalMs: number;
  maxDelayMs: number;
}): boolean {
  const { candleOpenTime, nowMs, intervalMs, maxDelayMs } = input;
  if (![candleOpenTime,nowMs,intervalMs,maxDelayMs].every(Number.isFinite)) return false;
  if (intervalMs <= 0 || maxDelayMs < 0) return false;
  const closeTimeMs = candleOpenTime * 1000 + intervalMs;
  const delayMs = nowMs - closeTimeMs;
  return delayMs >= -60_000 && delayMs <= maxDelayMs;
}


/** Mark a notification as sent only after delivery succeeds, then persist immediately. */
export async function deliverMonitorNotification(input: {
  id: string;
  sent: Set<string>;
  send: () => Promise<unknown>;
  persist: (sent: string[]) => Promise<void>;
}): Promise<void> {
  if (input.sent.has(input.id)) throw new Error('Notification already sent');
  await input.send();
  input.sent.add(input.id);
  await input.persist([...input.sent].slice(-2000));
}


/** Parse operator-configured spot symbols without allowing header/control characters. */
export function parseMonitorSymbols(value?: string): string[] {
  const configured=value?.trim();
  const raw=(configured||'BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT').split(',').map(s=>s.trim().toUpperCase());
  if(raw.some(symbol=>!symbol)) {
    throw new Error('WATCH_SYMBOLS 包含空交易对；请检查逗号分隔配置，本轮停止扫描。');
  }
  if(raw.some(symbol=>!/^[A-Z0-9]{4,30}$/.test(symbol))) {
    throw new Error('WATCH_SYMBOLS 包含无效交易对；仅允许4–30位英数字现货交易对。');
  }
  const unique=[...new Set(raw)];
  if(unique.length>12)throw new Error('WATCH_SYMBOLS 最多允许配置12个交易对；本轮停止扫描，避免静默遗漏币种。');
  return unique;
}
