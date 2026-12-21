import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSignalCandle } from './short-term-signal-candle-evaluator.mjs';

const signal = (patch = {}) => ({
  id: 'BTCUSDT:5m:test:1:long',
  interval: '5m',
  side: 'long',
  status: 'waiting_entry',
  generated_at: 1_000,
  entry_at: null,
  trigger_price: 100,
  invalidation_price: 95,
  target_price: 110,
  ...patch,
});
const candle = (patch = {}) => ({
  time: 300_000,
  open: 99,
  high: 103,
  low: 98,
  close: 102,
  closed: true,
  source: 'test-feed',
  ...patch,
});

test('does not enter before trigger, from a partial pre-publication candle, or on an unfinished candle', () => {
  assert.equal(evaluateSignalCandle(signal(), candle({ open: 99, high: 99.9, low: 98, close: 99.5 })).action, 'no_change');
  assert.equal(
    evaluateSignalCandle(signal({ generated_at: 301_000 }), candle()).action,
    'no_change',
  );
  assert.throws(() => evaluateSignalCandle(signal(), candle({ closed: false })), /已收盘/);
});

test('confirms an entry at trigger when the closed candle does not touch exits', () => {
  const result = evaluateSignalCandle(signal(), candle());
  assert.equal(result.action, 'entered');
  assert.equal(result.price, 100);
  assert.equal(result.at, 600_000);
  assert.equal(result.source, 'test-feed');
});

test('marks entry candle ambiguous when it also touches either exit level', () => {
  for (const patch of [{ low: 94 }, { high: 111 }, { low: 94, high: 111 }]) {
    const result = evaluateSignalCandle(signal(), candle(patch));
    assert.equal(result.action, 'ambiguous');
    assert.match(result.reason, /同一根 K 线/);
  }
});

test('settles only from a candle strictly after the recorded entry candle', () => {
  const entered = signal({ status: 'entered', entry_at: 600_000 });
  assert.equal(evaluateSignalCandle(entered, candle({ time: 300_000, high: 111 })).action, 'no_change');
  assert.equal(
    evaluateSignalCandle(
      signal({ status: 'entered', entry_at: 301_000 }),
      candle({ time: 300_000, high: 111 }),
    ).action,
    'no_change',
  );
  assert.equal(evaluateSignalCandle(entered, candle({ time: 600_000, high: 111 })).action, 'won');
  assert.equal(evaluateSignalCandle(entered, candle({ time: 600_000, low: 94 })).action, 'lost');
});

test('same post-entry candle touching stop and target is ambiguous, never a win', () => {
  const result = evaluateSignalCandle(
    signal({ status: 'entered', entry_at: 600_000 }),
    candle({ time: 600_000, low: 94, high: 111 }),
  );
  assert.equal(result.action, 'ambiguous');
  assert.notEqual(result.action, 'won');
});

test('supports short direction and rejects malformed OHLC', () => {
  const short = signal({
    side: 'short',
    trigger_price: 100,
    invalidation_price: 105,
    target_price: 90,
  });
  assert.equal(evaluateSignalCandle(short, candle({ low: 97 })).action, 'entered');
  assert.equal(
    evaluateSignalCandle({ ...short, status: 'entered', entry_at: 600_000 },
      candle({ time: 600_000, high: 106 })).action,
    'lost',
  );
  assert.throws(() => evaluateSignalCandle(signal(), candle({ high: 97, low: 98 })), /OHLC/);
});
