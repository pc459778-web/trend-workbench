import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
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

test('creates an integrity-checked backup and restores it to a separate file without overwriting the live ledger', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'short-ledger-backup-'));
  const filename = join(dir, 'signals.sqlite');
  const backupDirectory = join(dir, 'backups');
  const recoveryDirectory = join(dir, 'recovered');
  let ledger;
  let recoveredLedger;
  try {
    ledger = createShortTermSignalLedger({ filename });
    ledger.publish(signal());
    ledger.recordRejection({
      signal: {
        id: 'BTCUSDT:5m:rejected:1000:long',
        symbol: 'BTCUSDT',
        interval: '5m',
        side: 'long',
        family: 'momentum-burst',
        score: 40,
        triggerPrice: 100,
        invalidationPrice: 95,
        targetPrice: 110,
        asOf: 1000,
        reasons: ['coverage insufficient'],
        warnings: [],
      },
      httpStatus: 422,
      reason: '覆盖不足',
    });

    const backup = ledger.backup({ directory: backupDirectory });
    assert.equal(backup.integrity, 'ok');
    assert.deepEqual(backup.counts, { signals: 1, rejections: 1 });
    assert.match(backup.sha256, /^[a-f0-9]{64}$/);
    assert.equal((statSync(backup.path).mode & 0o777) & 0o077, 0);

    const corruptPath = join(dir, 'corrupt.sqlite');
    await writeFile(corruptPath, 'not a sqlite database');
    assert.throws(() => ledger.verifyBackup(corruptPath));
    assert.throws(() => ledger.restoreBackup({
      source: corruptPath,
      directory: recoveryDirectory,
    }));

    // A later live write must not alter the already-created snapshot.
    ledger.publish(signal({
      id: 'ETHUSDT:5m:momentum:2000:long',
      symbol: 'ETHUSDT',
      generatedAt: 2000,
    }));
    assert.equal(ledger.stats().published, 2);
    assert.deepEqual(ledger.verifyBackup(backup.path).counts, {
      signals: 1,
      rejections: 1,
    });

    const restored = ledger.restoreBackup({
      source: backup.path,
      directory: recoveryDirectory,
    });
    assert.equal(restored.integrity, 'ok');
    assert.equal(restored.sha256, backup.sha256);
    assert.deepEqual(restored.counts, { signals: 1, rejections: 1 });
    assert.notEqual(restored.path, filename);
    assert.notEqual(restored.path, backup.path);

    recoveredLedger = createShortTermSignalLedger({ filename: restored.path });
    assert.equal(recoveredLedger.stats().published, 1);
    assert.equal(recoveredLedger.rejectionStats().total, 1);
    assert.equal(ledger.stats().published, 2);
  } finally {
    recoveredLedger?.close();
    ledger?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('rejects reused signal IDs with conflicting core fields without changing the original record', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    const original = signal();
    ledger.publish(original);

    assert.throws(
      () => ledger.publish(signal({ symbol: 'ETHUSDT' })),
      (error) => error.code === 'SIGNAL_ID_CONFLICT' && /信号 ID 冲突/.test(error.message)
    );

    const stored = ledger.get(original.id);
    assert.equal(stored.symbol, 'BTCUSDT');
    assert.equal(stored.status, 'waiting_entry');
    assert.equal(ledger.stats().published, 1);
  } finally {
    ledger.close();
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

test('persists source candle evidence for automated lifecycle transitions', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    ledger.publish(signal());
    ledger.confirmEntry(signal().id, {
      price: 100,
      at: 2000,
      evidence: { source: 'test-feed', candleTime: 1500, open: 99, high: 102, low: 98, close: 101 },
    });
    ledger.settle(signal().id, {
      result: 'won',
      price: 110,
      at: 3000,
      reason: 'target touched',
      evidence: { source: 'test-feed', candleTime: 2000, open: 101, high: 111, low: 100, close: 109 },
    });
    const record = ledger.get(signal().id);
    assert.equal(record.evidence.lifecycle.length, 2);
    assert.equal(record.evidence.lifecycle[0].source, 'test-feed');
    assert.equal(record.evidence.lifecycle[1].candleTime, 2000);
    assert.equal(ledger.stats().winRateSampleSize, 1);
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


test('enforces chronological order for entry and settlement timestamps', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    ledger.publish(signal());

    assert.throws(
      () => ledger.confirmEntry(signal().id, { price: 100, at: 1000 }),
      /晚于信号生成时间/
    );

    ledger.confirmEntry(signal().id, { price: 100, at: 2000 });

    assert.throws(
      () => ledger.settle(signal().id, { result: 'won', price: 110, at: 2000 }),
      /晚于实际入场时间/
    );

    assert.throws(
      () => ledger.settle(signal().id, { result: 'won', price: 110, at: 2.5 }),
      /整数时间戳/
    );

    ledger.settle(signal().id, { result: 'won', price: 110, at: 3000 });
    assert.equal(ledger.get(signal().id).status, 'won');
  } finally {
    ledger.close();
  }
});

test('marks an entered signal ambiguous without counting it as a win or loss', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    ledger.publish(signal());
    ledger.confirmEntry(signal().id, { price: 100, at: 2000 });

    assert.throws(
      () => ledger.markAmbiguous(signal().id, { at: 2000 }),
      /晚于信号生成或入场时间/
    );

    const record = ledger.markAmbiguous(signal().id, {
      at: 3000,
      reason: '同一根K线同时触及止盈和止损，无法确定先后。',
    });

    assert.equal(record.status, 'ambiguous');
    assert.equal(record.settled_at, 3000);
    assert.equal(ledger.stats().ambiguous, 1);
    assert.equal(ledger.stats().triggered, 1, 'an ambiguous signal with a confirmed entry was triggered');
    assert.equal(ledger.stats().wins, 0);
    assert.equal(ledger.stats().losses, 0);
    assert.equal(ledger.stats().winRateSampleSize, 0);
  } finally {
    ledger.close();
  }
});


test('persists rejected signal audits without changing normal signal statistics', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'short-ledger-audit-'));
  const filename = join(dir, 'signals.sqlite');
  let ledger = createShortTermSignalLedger({ filename });
  try {
    const candidate = {
      id: 'BTCUSDT:5m:momentum-burst:1000:long',
      symbol: 'BTCUSDT',
      interval: '5m',
      side: 'long',
      family: 'momentum-burst',
      score: 82,
      triggerPrice: 100,
      invalidationPrice: 95,
      targetPrice: 110,
      asOf: 1000,
      reasons: ['test rejection'],
      warnings: [],
    };
    const saved = ledger.recordRejection({
      signal: candidate,
      httpStatus: 422,
      reason: '实际盈亏比不足 2R。',
    });
    assert.equal(saved.signal_id, candidate.id);
    assert.equal(saved.http_status, 422);
    assert.equal(saved.payload.symbol, 'BTCUSDT');
    assert.equal(ledger.rejectionStats().total, 1);
    assert.equal(ledger.stats().published, 0);

    ledger.close();
    ledger = createShortTermSignalLedger({ filename });

    const retried = ledger.recordRejection({
      signal: candidate,
      httpStatus: 422,
      reason: '实际盈亏比不足 2R。',
    });
    assert.equal(retried.rejection_id, saved.rejection_id);

    const rows = ledger.listRejections();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].reason, '实际盈亏比不足 2R。');
    assert.equal(rows[0].payload.id, candidate.id);
    assert.deepEqual(ledger.rejectionStats(), {
      total: 1,
      clientErrors: 1,
      serverErrors: 0,
    });
    assert.equal(ledger.stats().published, 0);
  } finally {
    ledger.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('deduplicates repeated rejection submissions by stable signal id', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    const candidate = {
      id: 'BTCUSDT:5m:momentum-burst:1000:long',
      symbol: 'BTCUSDT',
      interval: '5m',
      side: 'long',
      family: 'momentum-burst',
      score: 82,
      triggerPrice: 100,
      invalidationPrice: 95,
      targetPrice: 110,
      asOf: 1000,
      reasons: ['duplicate test'],
      warnings: [],
    };

    const first = ledger.recordRejection({
      signal: candidate, httpStatus: 422, reason: '实际盈亏比不足 2R。',
    });
    const second = ledger.recordRejection({
      signal: candidate, httpStatus: 422, reason: '实际盈亏比不足 2R。',
    });

    assert.equal(second.rejection_id, first.rejection_id);
    assert.equal(ledger.rejectionStats().total, 1);
    assert.equal(ledger.listRejections().length, 1);
    assert.equal(ledger.stats().published, 0);
  } finally {
    ledger.close();
  }
});


test('rejects conflicting retries for an existing rejection ID without changing the original audit', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    const candidate = {
      id: 'BTCUSDT:5m:rejection-conflict:1000:long',
      symbol: 'BTCUSDT',
      interval: '5m',
      side: 'long',
      family: 'momentum-burst',
      score: 82,
      triggerPrice: 100,
      invalidationPrice: 95,
      targetPrice: 110,
      asOf: 1000,
      reasons: ['conflict test'],
      warnings: [],
    };

    const first = ledger.recordRejection({
      signal: candidate,
      httpStatus: 422,
      reason: '实际盈亏比不足 2R。',
    });

    const conflictingRetries = [
      {
        signal: { ...candidate, triggerPrice: 101 },
        httpStatus: 422,
        reason: '实际盈亏比不足 2R。',
      },
      {
        signal: candidate,
        httpStatus: 400,
        reason: '实际盈亏比不足 2R。',
      },
      {
        signal: candidate,
        httpStatus: 422,
        reason: '信号数据无效。',
      },
    ];

    for (const retry of conflictingRetries) {
      assert.throws(
        () => ledger.recordRejection(retry),
        error => error.code === 'REJECTION_ID_CONFLICT'
      );
    }

    const rows = ledger.listRejections();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].rejection_id, first.rejection_id);
    assert.equal(rows[0].http_status, 422);
    assert.equal(rows[0].reason, '实际盈亏比不足 2R。');
    assert.equal(rows[0].payload.triggerPrice, 100);
    assert.equal(ledger.rejectionStats().total, 1);
  } finally {
    ledger.close();
  }
});

test('migrates legacy rejection audits without losing records', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'short-ledger-legacy-'));
  const filename = join(dir, 'legacy.sqlite');
  const candidate = {
    id: 'BTCUSDT:5m:legacy-migration:1000:long',
    symbol: 'BTCUSDT',
    interval: '5m',
    side: 'long',
    family: 'momentum-burst',
    score: 82,
    triggerPrice: 100,
    invalidationPrice: 95,
    targetPrice: 110,
    asOf: 1000,
    reasons: ['legacy record'],
    warnings: [],
  };

  let legacyDb;
  let ledger;
  try {
    // 模拟升级前的旧版表结构：没有 idempotency_key。
    legacyDb = new DatabaseSync(filename);
    legacyDb.exec(`
      CREATE TABLE rejected_signals (
        rejection_id TEXT PRIMARY KEY,
        signal_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        interval TEXT NOT NULL,
        side TEXT NOT NULL,
        family TEXT NOT NULL,
        score REAL,
        rejected_at INTEGER NOT NULL,
        http_status INTEGER NOT NULL,
        reason TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
    `);

    const oldPayload = {
      id: candidate.id,
      symbol: candidate.symbol,
      interval: candidate.interval,
      side: candidate.side,
      family: candidate.family,
      score: candidate.score,
      asOf: candidate.asOf,
      reasons: candidate.reasons,
      warnings: candidate.warnings,
    };

    legacyDb.prepare(`
      INSERT INTO rejected_signals (
        rejection_id, signal_id, symbol, interval, side, family,
        score, rejected_at, http_status, reason, payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'legacy-rejection-001',
      candidate.id,
      candidate.symbol,
      candidate.interval,
      candidate.side,
      candidate.family,
      candidate.score,
      2000,
      422,
      '旧版拒绝记录',
      JSON.stringify(oldPayload),
    );
    legacyDb.close();
    legacyDb = null;

    // 当前版本打开旧数据库，自动执行迁移。
    ledger = createShortTermSignalLedger({ filename });

    const rows = ledger.listRejections();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].rejection_id, 'legacy-rejection-001');
    assert.equal(rows[0].reason, '旧版拒绝记录');
    assert.equal(rows[0].payload.id, candidate.id);

    // Legacy records retain their original reason, but a reused ID with a
    // different known identity must never inherit that historical audit.
    assert.throws(
      () => ledger.recordRejection({
        signal: { ...candidate, symbol: 'ETHUSDT' },
        httpStatus: 422,
        reason: '新请求重复提交',
      }),
      error => error.code === 'REJECTION_ID_CONFLICT'
    );
    assert.equal(ledger.listRejections().length, 1);
    assert.equal(ledger.listRejections()[0].payload.symbol, 'BTCUSDT');
    assert.throws(
      () => ledger.recordRejection({
        signal: candidate,
        httpStatus: 400,
        reason: '新请求重复提交',
      }),
      error => error.code === 'REJECTION_ID_CONFLICT'
    );
    assert.equal(ledger.listRejections().length, 1);
    assert.equal(ledger.listRejections()[0].http_status, 422);

    // 同一信号重试应复用迁移后的历史记录。
    const retried = ledger.recordRejection({
      signal: candidate,
      httpStatus: 422,
      reason: '新请求重复提交',
    });

    assert.equal(retried.rejection_id, 'legacy-rejection-001');
    assert.equal(ledger.listRejections().length, 1);
    assert.equal(ledger.rejectionStats().total, 1);
  } finally {
    if (legacyDb) legacyDb.close();
    if (ledger) ledger.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('rejects invalid rejection audit metadata', () => {
  const ledger = createShortTermSignalLedger({ filename: ':memory:' });
  try {
    assert.throws(
      () => ledger.recordRejection({ signal: signal(), httpStatus: 200, reason: 'bad' }),
      /HTTP 状态码/
    );
    assert.throws(
      () => ledger.recordRejection({ signal: null, httpStatus: 422, reason: 'bad' }),
      /信号对象/
    );
    assert.equal(ledger.rejectionStats().total, 0);
  } finally {
    ledger.close();
  }
});
