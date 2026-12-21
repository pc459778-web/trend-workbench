import { evaluateSignalCandle } from './short-term-signal-candle-evaluator.mjs';

const intervalSeconds = Object.freeze({ '5m': 300, '15m': 900 });

function candleEvidence(candle, source, interval, at) {
  return {
    method: 'closed-candle-ohLC-touch',
    source,
    interval,
    candleTime: candle.time,
    candleCloseAt: at,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    priceBasis: 'OHLC触价模拟，不代表交易所真实成交',
  };
}

/**
 * Processes published crypto signals from closed market candles only.
 * No order is placed. Every state change stores its source candle evidence.
 */
export async function trackPublishedSignals({ ledger, getCandles, now = Date.now, onError = () => {}, paperLedger = null }) {
  if (!ledger || typeof ledger.list !== 'function' || typeof getCandles !== 'function') {
    throw new TypeError('信号跟踪器依赖无效。');
  }
  const allSignals = ledger.list({ limit: 1000 });
  const active = allSignals.filter(signal => ['waiting_entry', 'entered'].includes(signal.status));
  const groups = new Map();
  for (const signal of active) {
    if (!intervalSeconds[signal.interval] || !/^[A-Z0-9]{2,30}USDT$/.test(signal.symbol)) continue;
    const key = signal.symbol + ':' + signal.interval;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(signal);
  }

  const summary = { checked: active.length, entered: 0, won: 0, lost: 0, ambiguous: 0, dataGap: 0, expired: 0, errors: 0 };
  if (paperLedger) Object.assign(summary, { paperOpened: 0, paperBlocked: 0, paperClosed: 0, paperReview: 0, paperMarked: 0 });
  function syncPaperOpen(signal) {
    if (!paperLedger || !signal?.entry_price || !signal?.entry_at) return;
    try {
      const result = paperLedger.openFromSignal(signal);
      if (result.inserted) {
        if (result.allowed) summary.paperOpened++;
        else summary.paperBlocked++;
      }
    } catch (error) { summary.errors++; onError(error, { signalId: signal.id, stage: 'paper-open' }); }
  }
  function syncPaperClose(signalId, input) {
    if (!paperLedger) return;
    try { if (paperLedger.closeFromSignal(signalId, input)) summary.paperClosed++; }
    catch (error) { summary.errors++; onError(error, { signalId, stage: 'paper-close' }); }
  }
  function syncPaperReview(signalId, input) {
    if (!paperLedger) return;
    try { if (paperLedger.markReview(signalId, input)) summary.paperReview++; }
    catch (error) { summary.errors++; onError(error, { signalId, stage: 'paper-review' }); }
  }
  function syncPaperMark(signalId,candle,at,interval) {
    if (!paperLedger || !candle) return;
    try {
      const result=paperLedger.markPrice(signalId,{price:candle.close,at,candleTime:(candle.time+interval)*1000});
      if(result?.updated)summary.paperMarked++;
    } catch(error) { summary.errors++; onError(error,{signalId,stage:'paper-mark'}); }
  }
  if (paperLedger) {
    // Reconcile after process restarts: a signal may have transitioned just
    // before a crash, while its separate paper-account write was still pending.
    for (const signal of allSignals) {
      if (!signal.entry_price || !signal.entry_at) continue;
      syncPaperOpen(signal);
      if (signal.status === 'won' || signal.status === 'lost') {
        if (signal.exit_price && signal.settled_at) syncPaperClose(signal.id, {
          price: signal.exit_price, at: signal.settled_at, result: signal.status,
          reason: signal.result_reason, evidence: signal.evidence,
        });
      } else if (signal.status === 'ambiguous') {
        syncPaperReview(signal.id, {
          at: signal.settled_at || now(), reason: signal.result_reason, evidence: signal.evidence,
        });
      }
    }
  }
  const nowMs = now();
  const nowSec = Math.floor(nowMs / 1000);

  for (const signals of groups.values()) {
    const first = signals[0];
    const interval = intervalSeconds[first.interval];
    let data;
    try {
      data = await getCandles('crypto', first.symbol, first.interval, 100);
      if (!data || !Array.isArray(data.candles) || typeof data.source !== 'string' || !data.source.trim()) {
        throw new Error('行情源未提供可审计的 K 线或来源标识。');
      }
    } catch (error) {
      summary.errors++;
      onError(error, { symbol: first.symbol, interval: first.interval });
      continue;
    }

    const closed = data.candles
      .filter(c => c && c.closed === true && Number.isSafeInteger(c.time) &&
        c.time > 0 && c.time + interval <= nowSec - 1)
      .sort((a, b) => a.time - b.time);

    for (const original of signals) {
      let signal = original;
      const baselineMs = signal.status === 'entered' ? signal.entry_at : signal.generated_at;
      const expectedFirstOpen = Math.ceil(baselineMs / 1000 / interval) * interval;
      const candidates = closed.filter(c => (c.time + interval) * 1000 > baselineMs);
      if (!candidates.length) {
        const latest = closed.at(-1);
        if (latest && nowSec - (latest.time + interval) > interval * 3) {
          const evidence = {
            method: 'closed-candle-gap-check',
            source: data.source,
            interval: signal.interval,
            observedAt: nowMs,
            latestClosedCandleTime: latest.time,
          };
          try {
            if (signal.status === 'waiting_entry') {
              ledger.markUnentered(signal.id, 'data_gap', { evidence });
              summary.dataGap++;
            } else {
              ledger.markAmbiguous(signal.id, {
                at: nowMs,
                reason: '已入场后行情连续缺失，无法可靠确认止盈或止损。',
                evidence,
              });
              syncPaperReview(signal.id, { at: nowMs, reason: '已入场后行情连续缺失，无法可靠确认止盈或止损。', evidence });
              summary.ambiguous++;
            }
          } catch (error) { summary.errors++; onError(error, { signalId: signal.id }); }
        }
        continue;
      }

      let previousTime = null;
      let gapDetected = false;
      for (const candle of candidates) {
        const closeAt = (candle.time + interval) * 1000;
        const evidence = candleEvidence(candle, data.source, signal.interval, closeAt);
        if (previousTime === null && candle.time > expectedFirstOpen ||
            previousTime !== null && candle.time - previousTime > interval * 1.5) {
          const gapEvidence = {
            method: 'closed-candle-gap-check',
            source: data.source,
            interval: signal.interval,
            observedAt: nowMs,
            previousCandleTime: previousTime,
            nextCandleTime: candle.time,
          };
          try {
            if (signal.status === 'waiting_entry') {
              ledger.markUnentered(signal.id, 'data_gap', { evidence: gapEvidence });
              summary.dataGap++;
            } else {
              ledger.markAmbiguous(signal.id, {
                at: Math.max(nowMs, signal.entry_at + 1),
                reason: '入场后的 K 线序列存在缺口，无法可靠判定交易结果。',
                evidence: gapEvidence,
              });
              syncPaperReview(signal.id, { at: Math.max(nowMs, signal.entry_at + 1), reason: '入场后的 K 线序列存在缺口，无法可靠判定交易结果。', evidence: gapEvidence });
              summary.ambiguous++;
            }
          } catch (error) { summary.errors++; onError(error, { signalId: signal.id }); }
          gapDetected = true;
          break;
        }
        previousTime = candle.time;

        const outcome = evaluateSignalCandle(signal, {
          time: candle.time * 1000,
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close,
          closed: true,
          source: data.source,
        });
        if (outcome.action === 'no_change') continue;
        try {
          if (outcome.action === 'entered') {
            signal = ledger.confirmEntry(signal.id, {
              price: outcome.price,
              at: outcome.at,
              evidence,
            });
            syncPaperOpen(signal);
            summary.entered++;
            continue;
          }
          if (outcome.action === 'ambiguous') {
            ledger.markAmbiguous(signal.id, {
              at: outcome.at,
              reason: outcome.reason,
              evidence,
            });
            syncPaperReview(signal.id, { at: outcome.at, reason: outcome.reason, evidence });
            summary.ambiguous++;
            break;
          }
          if (outcome.action === 'won' || outcome.action === 'lost') {
            ledger.settle(signal.id, {
              result: outcome.action,
              price: outcome.price,
              at: outcome.at,
              reason: outcome.reason,
              evidence,
            });
            syncPaperClose(signal.id, { price: outcome.price, at: outcome.at, result: outcome.action, reason: outcome.reason, evidence });
            summary[outcome.action]++;
            break;
          }
        } catch (error) {
          summary.errors++;
          onError(error, { signalId: signal.id, candleTime: candle.time });
          break;
        }
      }
      if (gapDetected) continue;

      const latest = closed.at(-1);
      if (latest && signal.status === 'entered') syncPaperMark(signal.id,latest,nowMs,interval);
      if (latest && signal.status === 'waiting_entry' &&
          (latest.time + interval) * 1000 >= signal.generated_at + interval * 12 * 1000 &&
          nowSec - (latest.time + interval) <= interval * 3) {
        const evidence = {
          method: 'closed-candle-signal-expiry',
          source: data.source,
          interval: signal.interval,
          observedAt: nowMs,
          latestClosedCandleTime: latest.time,
          expiryBars: 12,
        };
        try {
          ledger.markUnentered(signal.id, 'expired', { evidence });
          summary.expired = (summary.expired || 0) + 1;
          continue;
        } catch (error) { summary.errors++; onError(error, { signalId: signal.id }); }
      }
      if (latest && nowSec - (latest.time + interval) > interval * 3 &&
          ['waiting_entry', 'entered'].includes(signal.status)) {
        const evidence = {
          method: 'closed-candle-gap-check',
          source: data.source,
          interval: signal.interval,
          observedAt: nowMs,
          latestClosedCandleTime: latest.time,
        };
        try {
          if (signal.status === 'waiting_entry') {
            ledger.markUnentered(signal.id, 'data_gap', { evidence });
            summary.dataGap++;
          } else {
            ledger.markAmbiguous(signal.id, {
              at: Math.max(nowMs, signal.entry_at + 1),
              reason: '入场后行情长时间未更新，无法可靠确认交易结果。',
              evidence,
            });
            syncPaperReview(signal.id, { at: Math.max(nowMs, signal.entry_at + 1), reason: '入场后行情长时间未更新，无法可靠确认交易结果。', evidence });
            summary.ambiguous++;
          }
        } catch (error) { summary.errors++; onError(error, { signalId: signal.id }); }
      }
    }
  }
  return summary;
}
