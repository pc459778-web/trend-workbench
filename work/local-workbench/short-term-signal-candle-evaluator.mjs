const intervalMs = Object.freeze({ '5m': 5 * 60_000, '15m': 15 * 60_000 });

function positive(value) {
  return Number.isFinite(value) && value > 0;
}

/**
 * Conservatively evaluates one fully closed OHLC candle for a published
 * simulation signal. This is bar-touch accounting, not an exchange fill.
 * Candle time must be the candle open time in Unix milliseconds.
 */
export function evaluateSignalCandle(signal, candle) {
  if (!signal || typeof signal !== 'object') throw new TypeError('信号无效。');
  if (!candle || typeof candle !== 'object' || candle.closed !== true) {
    throw new TypeError('只能评估已收盘 K 线。');
  }
  const duration = intervalMs[signal.interval];
  if (!duration || !['long', 'short'].includes(signal.side)) {
    throw new TypeError('信号周期或方向无效。');
  }
  if (!Number.isSafeInteger(candle.time) || candle.time <= 0 ||
      ![candle.open, candle.high, candle.low, candle.close].every(positive) ||
      candle.high < Math.max(candle.open, candle.close) ||
      candle.low > Math.min(candle.open, candle.close) ||
      candle.high < candle.low) {
    throw new TypeError('K 线 OHLC 或时间戳无效。');
  }
  if (![signal.trigger_price, signal.invalidation_price, signal.target_price].every(positive)) {
    throw new TypeError('信号价格无效。');
  }

  const candleCloseAt = candle.time + duration;
  const base = {
    candleTime: candle.time,
    candleCloseAt,
    source: typeof candle.source === 'string' && candle.source.trim()
      ? candle.source.slice(0, 160) : 'unknown',
  };
  const touched = (level) => candle.low <= level && candle.high >= level;
  const entryTouched = signal.side === 'long'
    ? candle.high >= signal.trigger_price
    : candle.low <= signal.trigger_price;
  const stopTouched = touched(signal.invalidation_price);
  const targetTouched = touched(signal.target_price);

  if (signal.status === 'waiting_entry') {
    // Never infer a trigger from price action before the signal existed.
    if (candle.time < signal.generated_at || candleCloseAt <= signal.generated_at || !entryTouched) {
      return { action: 'no_change', ...base };
    }
    // OHLC cannot prove whether entry happened before an exit level within
    // this same bar. Never award a win (or assert a loss) from that bar.
    if (stopTouched || targetTouched) {
      return {
        action: 'ambiguous',
        at: candleCloseAt,
        reason: '入场触发与止损/止盈位在同一根 K 线内出现，OHLC 无法证明先后顺序。',
        ...base,
      };
    }
    const entryPrice = signal.side === 'long'
      ? Math.max(signal.trigger_price, candle.open)
      : Math.min(signal.trigger_price, candle.open);
    return { action: 'entered', price: entryPrice, at: candleCloseAt, ...base };
  }

  if (signal.status !== 'entered' || candle.time < signal.entry_at || candleCloseAt <= signal.entry_at) {
    return { action: 'no_change', ...base };
  }
  if (stopTouched && targetTouched) {
    return {
      action: 'ambiguous',
      at: candleCloseAt,
      reason: '同一根已入场后的 K 线同时触及止损和止盈，无法确认先后顺序。',
      ...base,
    };
  }
  if (stopTouched) {
    return {
      action: 'lost',
      price: signal.side === 'long'
        ? Math.min(signal.invalidation_price, candle.open)
        : Math.max(signal.invalidation_price, candle.open),
      at: candleCloseAt,
      reason: '已入场后的已收盘 K 线触及止损位。',
      ...base,
    };
  }
  if (targetTouched) {
    return {
      action: 'won',
      price: signal.side === 'long'
        ? Math.max(signal.target_price, candle.open)
        : Math.min(signal.target_price, candle.open),
      at: candleCloseAt,
      reason: '已入场后的已收盘 K 线触及目标位。',
      ...base,
    };
  }
  return { action: 'no_change', ...base };
}
