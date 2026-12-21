import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createShortTermSignalLedger } from './short-term-signal-ledger.mjs';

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

test('requires actual trigger before entry and target or stop before settlement', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    ledger.publish(signal());
    assert.throws(() => ledger.confirmEntry(signal().id, { price: 99, at: 2000 }), /尚未满足/);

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
