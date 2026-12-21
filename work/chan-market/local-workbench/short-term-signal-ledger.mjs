import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const terminal = new Set([
  'won', 'lost', 'expired', 'untriggered', 'data_gap', 'ambiguous',
]);

const validSides = new Set(['long', 'short']);

function finitePositive(value) {
  return Number.isFinite(value) && value > 0;
}

function validateSignal(signal) {
  if (!signal || typeof signal !== 'object') throw new TypeError('信号必须是对象。');
  if (typeof signal.id !== 'string' || !signal.id.trim() || signal.id.length > 240) {
    throw new TypeError('信号必须有有效且稳定的 id。');
  }
  if (typeof signal.symbol !== 'string' || !signal.symbol.trim()) {
    throw new TypeError('缺少标的代码。');
  }
  if (!validSides.has(signal.side)) throw new TypeError('信号方向必须是 long 或 short。');
  if (!['5m', '15m'].includes(signal.interval)) throw new TypeError('不支持的短线周期。');
  if (!Number.isFinite(signal.generatedAt) || signal.generatedAt <= 0) {
    throw new TypeError('缺少有效信号生成时间。');
  }
  for (const field of ['triggerPrice', 'invalidationPrice', 'targetPrice']) {
    if (!finitePositive(signal[field])) throw new TypeError(`缺少有效${field}。`);
  }
  if (signal.side === 'long' &&
      !(signal.invalidationPrice < signal.triggerPrice &&
        signal.targetPrice > signal.triggerPrice)) {
    throw new TypeError('做多信号的止损、触发价、目标价关系不正确。');
  }
  if (signal.side === 'short' &&
      !(signal.targetPrice < signal.triggerPrice &&
        signal.triggerPrice < signal.invalidationPrice)) {
    throw new TypeError('做空信号的目标价、触发价、止损关系不正确。');
  }
}

function decode(row) {
  if (!row) return null;
  return {
    ...row,
    evidence: JSON.parse(row.evidence_json),
    warnings: JSON.parse(row.warnings_json),
    evidence_json: undefined,
    warnings_json: undefined,
  };
}

function defaultPath() {
  const base = process.env.XDG_CACHE_HOME || join(homedir(), '.cache');
  return join(base, 'TrendWorkbench', 'short-term-signals-v1.sqlite');
}

export function createShortTermSignalLedger({ filename = defaultPath() } = {}) {
  let db;
  let closed = false;

  function connection() {
    if (closed) throw new Error('信号账本已经关闭。');
    if (db) return db;

    if (filename !== ':memory:') {
      mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    }

    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(filename);
    db.exec(`
      PRAGMA busy_timeout=2000;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;

      CREATE TABLE IF NOT EXISTS signals (
        id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        interval TEXT NOT NULL,
        side TEXT NOT NULL,
        family TEXT NOT NULL,
        score REAL NOT NULL,
        generated_at INTEGER NOT NULL,
        trigger_price REAL NOT NULL,
        invalidation_price REAL NOT NULL,
        target_price REAL NOT NULL,
        status TEXT NOT NULL,
        entry_price REAL,
        entry_at INTEGER,
        exit_price REAL,
        settled_at INTEGER,
        result_reason TEXT,
        evidence_json TEXT NOT NULL,
        warnings_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS signals_generated
      ON signals(generated_at DESC, score DESC);

      CREATE INDEX IF NOT EXISTS signals_status
      ON signals(status, generated_at DESC);
    `);
    return db;
  }

  function get(id) {
    return decode(connection().prepare(
      'SELECT * FROM signals WHERE id=?'
    ).get(id));
  }

  function publish(signal) {
    validateSignal(signal);
    const conn = connection();
    const now = Date.now();

    conn.prepare(`
      INSERT OR IGNORE INTO signals (
        id,symbol,interval,side,family,score,generated_at,
        trigger_price,invalidation_price,target_price,status,
        evidence_json,warnings_json,created_at,updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,'waiting_entry',?,?,?,?)
    `).run(
      signal.id,
      signal.symbol,
      signal.interval,
      signal.side,
      signal.family || 'unknown',
      Number.isFinite(signal.score) ? signal.score : 0,
      signal.generatedAt,
      signal.triggerPrice,
      signal.invalidationPrice,
      signal.targetPrice,
      JSON.stringify(signal.evidence ?? {}),
      JSON.stringify(signal.warnings ?? []),
      now,
      now,
    );

    return { record: get(signal.id), inserted: conn.prepare(
      'SELECT changes() AS n'
    ).get().n === 1 };
  }

  function confirmEntry(id, { price, at }) {
    if (!finitePositive(price) || !Number.isFinite(at) || at <= 0) {
      throw new TypeError('实际入场价格和时间必须有效。');
    }
    const conn = connection();
    conn.exec('BEGIN IMMEDIATE');
    try {
      const row = get(id);
      if (!row) throw new Error('信号不存在。');
      if (row.status !== 'waiting_entry') throw new Error('只有等待入场的信号可以确认入场。');

      const inZone = row.side === 'long'
        ? price >= row.trigger_price
        : price <= row.trigger_price;

      if (!inZone) throw new Error('价格尚未满足信号触发价，不能确认入场。');

      conn.prepare(`
        UPDATE signals SET status='entered',entry_price=?,entry_at=?,updated_at=?
        WHERE id=? AND status='waiting_entry'
      `).run(price, at, Date.now(), id);

      conn.exec('COMMIT');
      return get(id);
    } catch (error) {
      conn.exec('ROLLBACK');
      throw error;
    }
  }

  function settle(id, { result, price, at, reason }) {
    if (!['won', 'lost'].includes(result)) throw new TypeError('结算结果只能是 won 或 lost。');
    if (!finitePositive(price) || !Number.isFinite(at) || at <= 0) {
      throw new TypeError('结算价格和时间必须有效。');
    }

    const conn = connection();
    conn.exec('BEGIN IMMEDIATE');
    try {
      const row = get(id);
      if (!row) throw new Error('信号不存在。');
      if (row.status !== 'entered') throw new Error('只有已确认入场的信号可以结算。');

      const targetReached = row.side === 'long'
        ? price >= row.target_price
        : price <= row.target_price;
      const stopReached = row.side === 'long'
        ? price <= row.invalidation_price
        : price >= row.invalidation_price;

      if (result === 'won' && !targetReached) throw new Error('价格未达到目标位，不能登记胜出。');
      if (result === 'lost' && !stopReached) throw new Error('价格未达到止损位，不能登记失败。');

      conn.prepare(`
        UPDATE signals SET status=?,exit_price=?,settled_at=?,
        result_reason=?,updated_at=? WHERE id=? AND status='entered'
      `).run(result, price, at, String(reason || ''), Date.now(), id);

      conn.exec('COMMIT');
      return get(id);
    } catch (error) {
      conn.exec('ROLLBACK');
      throw error;
    }
  }

  function markUnentered(id, status) {
    if (!['expired', 'untriggered', 'data_gap', 'ambiguous'].includes(status)) {
      throw new TypeError('无效的未入场结束状态。');
    }
    const result = connection().prepare(`
      UPDATE signals SET status=?,updated_at=?
      WHERE id=? AND status='waiting_entry'
    `).run(status, Date.now(), id);
    if (!result.changes) throw new Error('信号不存在或已经离开等待入场状态。');
    return get(id);
  }

  function list({ limit = 100, status } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw new RangeError('limit 必须是 1 至 1000。');
    }
    const conn = connection();
    const rows = status
      ? conn.prepare('SELECT * FROM signals WHERE status=? ORDER BY generated_at DESC,score DESC LIMIT ?').all(status, limit)
      : conn.prepare('SELECT * FROM signals ORDER BY generated_at DESC,score DESC LIMIT ?').all(limit);
    return rows.map(decode);
  }

  function stats() {
    const row = connection().prepare(`
      SELECT
        COUNT(*) AS published,
        SUM(CASE WHEN status IN ('entered','won','lost') THEN 1 ELSE 0 END) AS triggered,
        SUM(CASE WHEN status='won' THEN 1 ELSE 0 END) AS wins,
        SUM(CASE WHEN status='lost' THEN 1 ELSE 0 END) AS losses,
        SUM(CASE WHEN status='waiting_entry' THEN 1 ELSE 0 END) AS waiting_entry,
        SUM(CASE WHEN status='entered' THEN 1 ELSE 0 END) AS pending_settlement,
        SUM(CASE WHEN status='expired' THEN 1 ELSE 0 END) AS expired,
        SUM(CASE WHEN status='untriggered' THEN 1 ELSE 0 END) AS untriggered,
        SUM(CASE WHEN status='data_gap' THEN 1 ELSE 0 END) AS data_gap,
        SUM(CASE WHEN status='ambiguous' THEN 1 ELSE 0 END) AS ambiguous
      FROM signals
    `).get();

    const published = row.published || 0;
    const triggered = row.triggered || 0;
    const wins = row.wins || 0;
    const losses = row.losses || 0;
    const decided = wins + losses;

    return {
      published,
      triggered,
      wins,
      losses,
      waitingEntry: row.waiting_entry || 0,
      pendingSettlement: row.pending_settlement || 0,
      expired: row.expired || 0,
      untriggered: row.untriggered || 0,
      dataGap: row.data_gap || 0,
      ambiguous: row.ambiguous || 0,
      triggerRatePct: published ? triggered / published * 100 : null,
      winRatePct: decided ? wins / decided * 100 : null,
      winRateSampleSize: decided,
    };
  }

  return {
    publish, get, confirmEntry, settle, markUnentered, list, stats,
    close() {
      if (closed) return;
      closed = true;
      db?.close();
      db = undefined;
    },
  };
}
