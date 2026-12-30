import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { candidateGeneratedAt, candidateInitialLedgerStatus, createShortTermSignalLedger, resolveShortTermSignalLedgerPath } from './short-term-signal-ledger.mjs';

test('maps candidate readiness consistently before ledger lifecycle tracking', () => {
  const status = (entryStatus, ageSeconds = 30, candidateStatus = 'watch') =>
    candidateInitialLedgerStatus({ candidateStatus, entryStatus, ageSeconds, staleAfter: 600 });
  assert.equal(status('ready'), 'waiting_entry');
  assert.equal(status('waiting'), 'observe');
  assert.equal(status('observe'), 'observe');
  assert.equal(status('ready', 601), 'expired');
  assert.equal(status('observe', 601), 'expired');
  assert.equal(status('ready', 601, 'filtered'), 'filtered');
  assert.throws(() => status('unknown'), /入场准备状态无效/);
});

const signal = (patch = {}) => ({
  id: 'BTCUSDT:5m:momentum:1000:long',
  symbol: 'BTCUSDT',
  interval: '5m',
  side: 'long',
  family: 'momentum-burst',
  score: 82,
  generatedAt: 1000,
  triggerPrice: 100,
  invalidationPrice: 95,
  targetPrice: 110,
  evidence: { source: 'test' },
  warnings: [],
  ...patch,
});

test('persists rejected signal audit records across reopening', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'short-ledger-rejections-'));
  const filename = join(dir, 'signals.sqlite');
  let ledger = createShortTermSignalLedger({ filename });
  try {
    const rejection = ledger.recordRejection({
      signal: { id: 'BTCUSDT:5m:rejected', symbol: 'BTCUSDT', side: 'long' },
      httpStatus: 422,
      reason: '实际风险回报低于门槛。',
    });
    assert.equal(rejection.id, 1);
    assert.deepEqual(rejection.signal, {
      id: 'BTCUSDT:5m:rejected', symbol: 'BTCUSDT', side: 'long',
    });
    assert.equal(ledger.rejectionStats().total, 1);
    assert.equal(ledger.rejectionStats().http4xx, 1);
    assert.equal(ledger.rejectionStats().http5xx, 0);
    ledger.close();

    ledger = createShortTermSignalLedger({ filename });
    const records = ledger.listRejections({ limit: 10 });
    assert.equal(records.length, 1);
    assert.equal(records[0].httpStatus, 422);
    assert.equal(records[0].reason, '实际风险回报低于门槛。');
    assert.equal(records[0].signal.id, 'BTCUSDT:5m:rejected');
    assert.deepEqual(ledger.rejectionStats().byHttpStatus, { '422': 1 });
  } finally {
    ledger.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('validates rejected signal audit records and list limits', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    assert.throws(() => ledger.recordRejection({
      signal: [], httpStatus: 400, reason: 'invalid',
    }), /signal/);
    assert.throws(() => ledger.recordRejection({
      signal: { id: 'bad' }, httpStatus: 399, reason: 'invalid',
    }), /httpStatus/);
    assert.throws(() => ledger.recordRejection({
      signal: { id: 'bad' }, httpStatus: 400, reason: 'x'.repeat(2001),
    }), /reason/);
    assert.throws(() => ledger.listRejections({ limit: 0 }), /1 至 1000/);
    assert.equal(ledger.rejectionStats().total, 0);
  } finally {
    ledger.close();
  }
});

test('publishes idempotently and persists records after reopening', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'short-ledger-'));
  const filename = join(dir, 'signals.sqlite');
  let ledger = createShortTermSignalLedger({ filename });
  try {
    assert.equal(ledger.publish(signal()).inserted, true);
    assert.equal(ledger.publish(signal()).inserted, false);
    assert.equal(ledger.stats().published, 1);
    ledger.close();

    ledger = createShortTermSignalLedger({ filename });
    assert.equal(ledger.get(signal().id).status, 'waiting_entry');
    assert.equal(ledger.list()[0].evidence.source, 'test');
  } finally {
    ledger.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('retries the same signal idempotently when only generatedAt changes', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    const original = signal();
    assert.equal(ledger.publish(original).inserted, true);

    const retry = { ...original, generatedAt: original.generatedAt + 5000 };
    const second = ledger.publish(retry);

    assert.equal(second.inserted, false);
    assert.equal(second.record.id, original.id);
    assert.equal(second.record.generated_at, original.generatedAt);
    assert.equal(ledger.stats().published, 1);
  } finally {
    ledger.close();
  }
});

test('promotes an observed signal to waiting entry when the same candle later qualifies', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    const initial = signal({ evidence: { source: 'watch-monitor', asOf: 1000, stage: 'observe' } });
    const first = ledger.publish(initial, 'observe', '确认条件尚未满足。');
    assert.equal(first.inserted, true);
    assert.equal(first.record.status, 'observe');

    const qualified = signal({
      score: 91,
      evidence: { source: 'watch-monitor', asOf: 1000, stage: 'ready' },
      warnings: ['实际入场仍需后续K线触发。'],
    });
    const promoted = ledger.publish(qualified, 'waiting_entry');
    assert.equal(promoted.inserted, false);
    assert.equal(promoted.promoted, true);
    assert.equal(promoted.record.status, 'waiting_entry');
    assert.equal(promoted.record.score, 91);
    assert.equal(promoted.record.evidence.stage, 'ready');
    assert.equal(promoted.record.evidence.firstObservation.status, 'observe');
    assert.equal(promoted.record.evidence.firstObservation.evidence.stage, 'observe');

    const duplicate = ledger.publish(qualified, 'waiting_entry');
    assert.equal(duplicate.promoted, false);
    assert.equal(duplicate.record.status, 'waiting_entry');
    assert.equal(ledger.stats().published, 1);
    assert.equal(ledger.stats().eligible, 1);
  } finally {
    ledger.close();
  }
});

test('promotes a scanner-filtered candidate only after the scanner later qualifies it', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    const initial = signal({ evidence: { source: 'watch-monitor', asOf: 1000, candidateStatus: 'filtered', entryStatus: 'waiting' } });
    const first = ledger.publish(initial, 'filtered', '能量条件暂未满足。');
    assert.equal(first.record.status, 'filtered');

    const qualified = signal({
      evidence: { source: 'watch-monitor', asOf: 1000, candidateStatus: 'watch', entryStatus: 'ready' },
    });
    const promoted = ledger.publish(qualified, 'waiting_entry');
    assert.equal(promoted.promoted, true);
    assert.equal(promoted.record.status, 'waiting_entry');
    assert.equal(promoted.record.evidence.firstObservation.status, 'filtered');
    assert.equal(promoted.record.evidence.firstObservation.evidence.candidateStatus, 'filtered');
    assert.equal(ledger.stats().published, 1);
    assert.equal(ledger.stats().filtered, 0);
  } finally {
    ledger.close();
  }
});

test('requires actual trigger before entry and target or stop before settlement', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    ledger.publish(signal());
    assert.throws(() => ledger.confirmEntry(signal().id, { price: 99, at: 2000 }), /尚未满足/);

    assert.throws(() => ledger.confirmEntry(signal().id, { price: 101, at: 2050 }), /低于2R/);

    ledger.confirmEntry(signal().id, { price: 100, at: 2100 });
    assert.equal(ledger.get(signal().id).status, 'entered');

    assert.throws(() => ledger.settle(signal().id, {
      result: 'won', price: 105, at: 2200,
    }), /未达到目标位/);

    ledger.settle(signal().id, {
      result: 'won', price: 110, at: 2300, reason: 'target reached',
    });
    assert.equal(ledger.get(signal().id).status, 'won');
    assert.throws(() => ledger.settle(signal().id, {
      result: 'lost', price: 95, at: 2400,
    }), /只有已确认入场/);
  } finally {
    ledger.close();
  }
});

test('filters long and short candidates below 2R at the ledger boundary', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  const long = signal({ id: 'LOWRR-LONG', targetPrice: 105 });
  const short = signal({
    id: 'LOWRR-SHORT',
    symbol: 'ETHUSDT',
    side: 'short',
    triggerPrice: 100,
    invalidationPrice: 105,
    targetPrice: 95,
  });
  try {
    const longResult = ledger.publish(long);
    const shortResult = ledger.publish(short);
    assert.equal(longResult.record.status, 'filtered');
    assert.equal(shortResult.record.status, 'filtered');
    assert.match(longResult.record.result_reason, /低于2R/);
    assert.match(shortResult.record.result_reason, /低于2R/);
    assert.equal(longResult.record.evidence.verifiedRiskReward, 1);
    assert.equal(shortResult.record.evidence.verifiedRiskReward, 1);
    assert.equal(ledger.stats().published, 2);
    assert.equal(ledger.stats().eligible, 0);
    assert.equal(ledger.stats().filtered, 2);
    assert.throws(() => ledger.confirmEntry(long.id, { price: 100, at: 2000 }), /只有等待入场/);
  } finally {
    ledger.close();
  }
});

test('filters candidates whose reported reward ratio disagrees with their actual prices', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    const result = ledger.publish(signal({
      id: 'MISMATCH-RR',
      evidence: { source: 'test', riskReward: 3 },
    }));
    assert.equal(result.record.status, 'filtered');
    assert.match(result.record.result_reason, /不一致/);
    assert.equal(result.record.evidence.verifiedRiskReward, 2);
    assert.ok(result.record.warnings.some(item => item.includes('不一致')));
    assert.equal(ledger.stats().eligible, 0);
  } finally {
    ledger.close();
  }
});

test('does not promote a ledger-filtered signal when its original candidate was not scanner-filtered', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    const lowReward = signal({
      id: 'LEDGER-FILTERED',
      targetPrice: 105,
      evidence: { source: 'watch-monitor', candidateStatus: 'watch', entryStatus: 'ready' },
    });
    const first = ledger.publish(lowReward, 'waiting_entry');
    assert.equal(first.record.status, 'filtered');

    const corrected = signal({
      id: 'LEDGER-FILTERED',
      evidence: { source: 'watch-monitor', candidateStatus: 'watch', entryStatus: 'ready' },
    });
    const retry = ledger.publish(corrected, 'waiting_entry');
    assert.equal(retry.promoted, false);
    assert.equal(retry.record.status, 'filtered');
    assert.equal(ledger.stats().filtered, 1);
  } finally {
    ledger.close();
  }
});

test('calculates trigger rate and win rate without counting pending or expired signals', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    ledger.publish(signal());
    ledger.publish(signal({
      id: 'ETHUSDT:5m:momentum:1000:long',
      symbol: 'ETHUSDT',
    }));
    ledger.confirmEntry(signal().id, { price: 100, at: 2000 });
    ledger.settle(signal().id, { result: 'won', price: 110, at: 3000 });
    ledger.markUnentered('ETHUSDT:5m:momentum:1000:long', 'expired');
    assert.equal(ledger.get('ETHUSDT:5m:momentum:1000:long').evidence.expiredOnArrival, undefined);

    const stats = ledger.stats();
    assert.equal(stats.published, 2);
    assert.equal(stats.triggered, 1);
    assert.equal(stats.wins, 1);
    assert.equal(stats.losses, 0);
    assert.equal(stats.triggerRatePct, 50);
    assert.equal(stats.winRatePct, 100);
    assert.equal(stats.winRateSampleSize, 1);
    assert.equal(stats.expired, 1);
  } finally {
    ledger.close();
  }
});

test('rejects invalid direction, interval and risk geometry', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    assert.throws(() => ledger.publish(signal({ side: 'neutral' })), /方向/);
    assert.throws(() => ledger.publish(signal({ interval: '1h' })), /周期/);
    assert.throws(() => ledger.publish(signal({ targetPrice: 99 })), /关系不正确/);
  } finally {
    ledger.close();
  }
});

test('keeps newest signals first and score descending for equal generation time', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    ledger.publish(signal({ id: 'a', score: 70 }));
    ledger.publish(signal({ id: 'b', score: 90 }));
    ledger.publish(signal({ id: 'c', generatedAt: 2000, score: 60 }));
    assert.deepEqual(ledger.list().map(x => x.id), ['c', 'b', 'a']);
  } finally {
    ledger.close();
  }
});


test('records filtered and stale candidates instead of silently omitting them', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    ledger.publish(signal(), 'waiting_entry');
    ledger.publish(signal({
      id: 'ETHUSDT:5m:momentum:1000:long',
      symbol: 'ETHUSDT',
    }), 'filtered');
    ledger.publish(signal({
      id: 'SOLUSDT:15m:momentum:1000:short',
      symbol: 'SOLUSDT',
      interval: '15m',
      side: 'short',
      triggerPrice: 100,
      invalidationPrice: 105,
      targetPrice: 90,
    }), 'expired');

    const stats = ledger.stats();
    assert.equal(stats.published, 3);
    assert.equal(stats.eligible, 1);
    assert.equal(stats.filtered, 1);
    assert.equal(stats.waitingEntry, 1);
    assert.equal(stats.expired, 1);
    assert.equal(stats.triggerRatePct, 0);
    assert.equal(ledger.get('ETHUSDT:5m:momentum:1000:long').status, 'filtered');
    assert.equal(ledger.get('SOLUSDT:15m:momentum:1000:short').status, 'expired');
    assert.equal(ledger.get('SOLUSDT:15m:momentum:1000:short').evidence.expiredOnArrival, true);
    assert.throws(() => ledger.confirmEntry(
      'ETHUSDT:5m:momentum:1000:long',
      { price: 100, at: 2000 },
    ), /只有等待入场/);
  } finally {
    ledger.close();
  }
});


test('excludes pre-entry data gaps and ambiguous outcomes from the trigger-rate denominator', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    ledger.publish(signal());
    ledger.publish(signal({
      id: 'ETHUSDT:5m:momentum:1000:long',
      symbol: 'ETHUSDT',
    }));
    ledger.publish(signal({
      id: 'SOLUSDT:5m:momentum:1000:long',
      symbol: 'SOLUSDT',
    }));

    ledger.markUnentered('ETHUSDT:5m:momentum:1000:long', 'data_gap');
    ledger.markUnentered('SOLUSDT:5m:momentum:1000:long', 'ambiguous');

    const stats = ledger.stats();
    assert.equal(stats.published, 3);
    assert.equal(stats.eligible, 1);
    assert.equal(stats.triggered, 0);
    assert.equal(stats.triggerRatePct, 0);
  } finally {
    ledger.close();
  }
});

test('records non-ready observation candidates without advancing or counting them as eligible', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    const candidate = signal({ evidence: { asOf: 1000, entryStatus: 'observe' } });
    ledger.publish(candidate, 'observe', '高周期或能量确认不足，仅供观察。');
    assert.equal(ledger.get(candidate.id).status, 'observe');
    assert.equal(ledger.advance(candidate.id, [closedBar(1300, 99, 101, 98, 100)]).status, 'observe');
    assert.equal(ledger.stats().published, 1);
    assert.equal(ledger.stats().observe, 1);
    assert.equal(ledger.stats().eligible, 0);
    assert.equal(ledger.stats().triggered, 0);
  } finally { ledger.close(); }
});

test('rejects unsupported initial signal states', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    assert.throws(() => ledger.publish(signal(), 'won'), /初始状态/);
  } finally {
    ledger.close();
  }
});


const closedBar = (time, open, high, low, close) => ({
  time, open, high, low, close, closed: true,
});

test('marks a waiting signal ambiguous through the public ledger API', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    ledger.publish(signal());
    const record = ledger.markAmbiguous(signal().id, {
      at: 2000,
      reason: '入场结果无法可靠判定。',
    });
    assert.equal(record.status, 'ambiguous');
    assert.equal(ledger.stats().ambiguous, 1);
    assert.equal(ledger.stats().eligible, 0);
    assert.equal(ledger.stats().winRateSampleSize, 0);
  } finally {
    ledger.close();
  }
});

test('marks an entered signal ambiguous without counting it as a win or loss', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    ledger.publish(signal());
    ledger.confirmEntry(signal().id, { price: 100, at: 1500 });
    const record = ledger.markAmbiguous(signal().id, {
      at: 2000,
      reason: '止损与目标先后顺序无法判定。',
    });
    assert.equal(record.status, 'ambiguous');
    assert.equal(record.exit_price, null);
    assert.equal(ledger.stats().triggered, 1);
    assert.equal(ledger.stats().ambiguous, 1);
    assert.equal(ledger.stats().wins, 0);
    assert.equal(ledger.stats().losses, 0);
    assert.equal(ledger.stats().winRateSampleSize, 0);
  } finally {
    ledger.close();
  }
});

test('malformed closed candle pauses advancement instead of causing a false expiry', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    const candidate = signal({ evidence: { asOf: 1000 } });
    ledger.publish(candidate);
    const candles = Array.from({ length: 12 }, (_, index) =>
      closedBar(1300 + index * 300, 99, 99.9, 98, 99.5),
    );
    candles[0] = closedBar(1300, 99, 97, 98, 99);

    const result = ledger.advance(candidate.id, candles);

    assert.equal(result.status, 'waiting_entry');
    assert.equal(result.evidence.lastEvaluatedBarTime, undefined);
    assert.equal(result.evidence.processingWarning.phase, 'validate');
    assert.equal(ledger.stats().expired, 0);
    assert.equal(ledger.stats().waitingEntry, 1);
    const corrected = [...candles];
    corrected[0] = closedBar(1300, 99, 101, 98, 100);
    const resumed = ledger.advance(candidate.id, corrected);
    assert.equal(resumed.status, 'entered');
    assert.equal(resumed.evidence.processingWarning, undefined);
  } finally {
    ledger.close();
  }
});


test('rejects a long gap entry when the actual fill would fall below 2R', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    ledger.publish(signal({ evidence: { asOf: 1000 } }));
    const skipped = ledger.advance(signal().id, [
      closedBar(1300, 101, 103, 99, 102),
    ]);
    assert.equal(skipped.status, 'untriggered');
    assert.equal(skipped.entry_price, null);
    assert.match(skipped.result_reason, /低于2R/);
    assert.equal(skipped.evidence.rejectedEntryPrice, 101);
    assert.ok(skipped.evidence.rejectedEntryRiskReward < 2);
    assert.equal(ledger.stats().triggered, 0);
  } finally {
    ledger.close();
  }
});

test('rejects a short gap entry when the actual fill would fall below 2R', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  const short = signal({
    id: 'ETHUSDT:5m:momentum:1000:short',
    symbol: 'ETHUSDT',
    side: 'short',
    invalidationPrice: 105,
    targetPrice: 90,
    evidence: { asOf: 1000 },
  });
  try {
    ledger.publish(short);
    const skipped = ledger.advance(short.id, [
      closedBar(1300, 99, 101, 97, 98),
    ]);
    assert.equal(skipped.status, 'untriggered');
    assert.equal(skipped.entry_price, null);
    assert.match(skipped.result_reason, /低于2R/);
    assert.ok(skipped.evidence.rejectedEntryRiskReward < 2);
    assert.equal(ledger.stats().triggered, 0);
  } finally {
    ledger.close();
  }
});

test('automatically enters at the trigger and records a target win from later closed candles', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    ledger.publish(signal({ evidence: { asOf: 1000 } }));
    const entered = ledger.advance(signal().id, [
      closedBar(1300, 99, 101, 98, 100),
    ]);
    assert.equal(entered.status, 'entered');
    assert.equal(entered.entry_price, 100);

    const won = ledger.advance(signal().id, [
      closedBar(1600, 100, 111, 99, 110),
    ]);
    assert.equal(won.status, 'won');
    assert.equal(won.exit_price, 110);
    assert.equal(ledger.stats().triggered, 1);
    assert.equal(ledger.stats().wins, 1);
    assert.equal(ledger.stats().winRatePct, 100);
  } finally {
    ledger.close();
  }
});

test('automatically records a short stop loss without selecting only winners', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  const short = signal({
    id: 'ETHUSDT:5m:momentum:1000:short',
    symbol: 'ETHUSDT',
    side: 'short',
    triggerPrice: 100,
    invalidationPrice: 105,
    targetPrice: 90,
    evidence: { asOf: 1000 },
  });
  try {
    ledger.publish(short);
    assert.equal(ledger.advance(short.id, [
      closedBar(1300, 101, 102, 99, 100),
    ]).status, 'entered');
    const lost = ledger.advance(short.id, [
      closedBar(1600, 104, 106, 99, 105),
    ]);
    assert.equal(lost.status, 'lost');
    assert.equal(lost.exit_price, 105);
    assert.equal(ledger.stats().losses, 1);
    assert.equal(ledger.stats().winRatePct, 0);
    assert.equal(ledger.stats().winRateSampleSize, 1);
  } finally {
    ledger.close();
  }
});

test('same-candle stop and target touches are marked ambiguous, not counted as wins', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    ledger.publish(signal({ evidence: { asOf: 1000 } }));
    assert.equal(ledger.advance(signal().id, [
      closedBar(1300, 99, 101, 98, 100),
    ]).status, 'entered');
    const ambiguous = ledger.advance(signal().id, [
      closedBar(1600, 100, 111, 94, 100),
    ]);
    assert.equal(ambiguous.status, 'ambiguous');
    assert.equal(ledger.stats().triggered, 1);
    assert.equal(ledger.stats().ambiguous, 1);
    assert.equal(ledger.stats().winRateSampleSize, 0);
    assert.equal(ledger.stats().winRatePct, null);
  } finally {
    ledger.close();
  }
});

test('two bars without a trigger become untriggered and a missing candle becomes data_gap', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    ledger.publish(signal({ evidence: { asOf: 1000 } }));
    const untriggered = ledger.advance(signal().id, [
      closedBar(1300, 99, 99.5, 98, 99),
      closedBar(1600, 99, 99.5, 98, 99),
    ]);
    assert.equal(untriggered.status, 'untriggered');

    const gapSignal = signal({
      id: 'ETHUSDT:5m:momentum:1000:long',
      symbol: 'ETHUSDT',
      evidence: { asOf: 1000 },
    });
    ledger.publish(gapSignal);
    const gap = ledger.advance(gapSignal.id, [
      closedBar(1600, 99, 101, 98, 100),
    ]);
    assert.equal(gap.status, 'data_gap');
    assert.equal(ledger.stats().untriggered, 1);
    assert.equal(ledger.stats().dataGap, 1);
  } finally {
    ledger.close();
  }
});


test('advances active signals from closed candles and records target outcome', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    ledger.publish(signal({ generatedAt: 1_000_000, evidence: { asOf: 1000 } }));
    const rows = ledger.advanceAll('BTCUSDT', '5m', [
      { time: 1300, open: 99, high: 102, low: 98, close: 101, closed: true },
      { time: 1600, open: 101, high: 111, low: 100, close: 109, closed: true },
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'won');
    assert.equal(rows[0].entry_price, 100);
    assert.equal(rows[0].exit_price, 110);
    assert.equal(ledger.stats().winRateSampleSize, 1);
  } finally { ledger.close(); }
});

test('advances automatic signals only with candles from their own venue', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    const base = signal({ generatedAt: 1_000_000, evidence: { asOf: 1000, source: 'automatic-universe' } });
    ledger.publish({ ...base, id: 'binance:' + base.id, evidence: { ...base.evidence, venue: 'binance' } });
    ledger.publish({ ...base, id: 'okx:' + base.id, evidence: { ...base.evidence, venue: 'okx' } });

    const advanced = ledger.advanceAll('BTCUSDT', '5m', [
      closedBar(1300, 99, 102, 98, 101),
      closedBar(1600, 101, 111, 100, 109),
    ], { source: 'automatic-universe', venue: 'binance' });

    assert.equal(advanced.length, 1);
    assert.equal(advanced[0].id, 'binance:' + base.id);
    assert.equal(advanced[0].status, 'won');
    assert.equal(ledger.get('okx:' + base.id).status, 'waiting_entry');
  } finally {
    ledger.close();
  }
});

test('watch-monitor candle batches do not advance automatic-universe signals', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    const base = signal({ generatedAt: 1_000_000, evidence: { asOf: 1000 } });
    ledger.publish({ ...base, id: 'automatic:' + base.id, evidence: { ...base.evidence, source: 'automatic-universe', venue: 'binance' } });
    ledger.publish({ ...base, id: 'watch:' + base.id, evidence: { ...base.evidence, source: 'watch-monitor' } });

    const advanced = ledger.advanceAll('BTCUSDT', '5m', [
      closedBar(1300, 99, 102, 98, 101),
      closedBar(1600, 101, 111, 100, 109),
    ], { source: 'watch-monitor' });

    assert.equal(advanced.length, 1);
    assert.equal(advanced[0].id, 'watch:' + base.id);
    assert.equal(ledger.get('automatic:' + base.id).status, 'waiting_entry');
  } finally {
    ledger.close();
  }
});

test('moves the legacy cache ledger to durable state storage without losing records', async () => {
  const root = await mkdtemp(join(tmpdir(), 'short-ledger-migration-'));
  const home = join(root, 'home');
  const cache = join(root, 'cache');
  const state = join(root, 'state');
  const legacy = join(cache, 'TrendWorkbench', 'short-term-signals-v1.sqlite');
  const env = { XDG_CACHE_HOME: cache, XDG_STATE_HOME: state };
  let original;
  try {
    original = createShortTermSignalLedger({ filename: legacy });
    original.publish(signal({ evidence: { source: 'legacy-cache' } }));
    original.close();
    original = undefined;

    const migratedPath = resolveShortTermSignalLedgerPath({ env, home });
    assert.equal(migratedPath, join(state, 'TrendWorkbench', 'short-term-signals-v1.sqlite'));
    assert.equal(existsSync(legacy), true, 'legacy file remains as a recoverable backup');

    const migrated = createShortTermSignalLedger({ filename: migratedPath });
    try {
      assert.equal(migrated.get(signal().id).evidence.source, 'legacy-cache');
      assert.equal(migrated.stats().published, 1);
    } finally {
      migrated.close();
    }
  } finally {
    original?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('allows an explicit signal ledger path override', () => {
  assert.equal(
    resolveShortTermSignalLedgerPath({ env: { TREND_SIGNAL_LEDGER_PATH: '/custom/signals.sqlite' }, home: '/home/test' }),
    '/custom/signals.sqlite',
  );
});

test('uses the exchange candle timestamp as the candidate event time', () => {
  assert.equal(candidateGeneratedAt(1_800_000_000), 1_800_000_000_000);
  assert.throws(() => candidateGeneratedAt(0), /Unix秒时间戳/);
  assert.throws(() => candidateGeneratedAt(Number.NaN), /Unix秒时间戳/);
});
