import {
  chmodSync, closeSync, copyFileSync, mkdirSync, openSync, readSync,
  statSync, unlinkSync,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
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
  if (!Number.isSafeInteger(signal.generatedAt) || signal.generatedAt <= 0) {
    throw new TypeError('信号生成时间必须是有效的毫秒整数时间戳。');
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

  const risk = signal.side === 'long'
    ? signal.triggerPrice - signal.invalidationPrice
    : signal.invalidationPrice - signal.triggerPrice;
  const reward = signal.side === 'long'
    ? signal.targetPrice - signal.triggerPrice
    : signal.triggerPrice - signal.targetPrice;
  if (!(risk > 0) || !Number.isFinite(reward / risk) || reward / risk < 2 - 1e-9) {
    throw new TypeError('信号盈亏比必须达到至少 2R。');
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

function defaultBackupDirectory() {
  const base = process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state');
  return join(base, 'TrendWorkbench', 'backups');
}

function defaultRecoveryDirectory() {
  const base = process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state');
  return join(base, 'TrendWorkbench', 'recovered');
}

function sqlString(value) {
  return "'" + String(value).replaceAll("'", "''") + "'";
}

function sha256File(path) {
  const hash = createHash('sha256');
  const fd = openSync(path, 'r');
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let bytesRead;
    while ((bytesRead = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}

function inspectDatabaseFile(path) {
  const absolutePath = resolve(path);
  const info = statSync(absolutePath);
  if (!info.isFile()) throw new TypeError('备份路径必须指向普通文件。');

  const { DatabaseSync } = require('node:sqlite');
  const snapshot = new DatabaseSync(absolutePath, { readOnly: true });
  try {
    snapshot.exec('PRAGMA query_only=ON;');
    const integrity = snapshot.prepare('PRAGMA integrity_check').get();
    if (integrity?.integrity_check !== 'ok') {
      throw new Error('SQLite 备份完整性检查失败。');
    }

    const tables = snapshot.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('signals','rejected_signals')"
    ).all().map(row => row.name);
    if (!tables.includes('signals') || !tables.includes('rejected_signals')) {
      throw new Error('SQLite 备份缺少信号或拒绝审计数据表。');
    }

    const counts = {
      signals: snapshot.prepare('SELECT COUNT(*) AS n FROM signals').get().n,
      rejections: snapshot.prepare('SELECT COUNT(*) AS n FROM rejected_signals').get().n,
    };
    return {
      path: absolutePath,
      integrity: 'ok',
      counts,
      sizeBytes: info.size,
      sha256: sha256File(absolutePath),
    };
  } finally {
    snapshot.close();
  }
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

      CREATE TABLE IF NOT EXISTS rejected_signals (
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
      CREATE INDEX IF NOT EXISTS rejected_signals_time
        ON rejected_signals(rejected_at DESC);
      CREATE INDEX IF NOT EXISTS rejected_signals_symbol
        ON rejected_signals(symbol, rejected_at DESC);

    `);
    const rejectionColumns = db.prepare("PRAGMA table_info(rejected_signals)").all();
    if (!rejectionColumns.some((column) => column.name === "idempotency_key")) {
      db.exec("ALTER TABLE rejected_signals ADD COLUMN idempotency_key TEXT");
    }
    db.exec(`
      UPDATE rejected_signals
      SET idempotency_key = 'legacy:' || rejection_id
      WHERE idempotency_key IS NULL OR idempotency_key = '';
      CREATE UNIQUE INDEX IF NOT EXISTS rejected_signals_idempotency
      ON rejected_signals(idempotency_key);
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

    const inserted = conn.prepare(
      'SELECT changes() AS n'
    ).get().n === 1;
    const record = get(signal.id);

    if (!inserted) {
      const identityMatches = record &&
        record.symbol === signal.symbol &&
        record.interval === signal.interval &&
        record.side === signal.side &&
        record.family === (signal.family || 'unknown') &&
        record.score === (Number.isFinite(signal.score) ? signal.score : 0) &&
        record.generated_at === signal.generatedAt &&
        record.trigger_price === signal.triggerPrice &&
        record.invalidation_price === signal.invalidationPrice &&
        record.target_price === signal.targetPrice;

      if (!identityMatches) {
        const error = new Error(
          `信号 ID 冲突：${signal.id} 已存在，但核心信号内容不同。`
        );
        error.code = 'SIGNAL_ID_CONFLICT';
        throw error;
      }
    }

    return { record, inserted };
  }

  function lifecycleEvidence(row, evidence) {
    if (evidence === undefined) return JSON.stringify(row.evidence && typeof row.evidence === 'object' ? row.evidence : {});
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
      throw new TypeError('生命周期行情证据格式无效。');
    }
    const serialized = JSON.stringify(evidence);
    if (serialized.length > 4000) throw new TypeError('生命周期行情证据超过 4000 字符。');
    const current = row.evidence && typeof row.evidence === 'object'
      ? row.evidence
      : JSON.parse(row.evidence_json || '{}');
    const lifecycle = Array.isArray(current.lifecycle) ? current.lifecycle : [];
    return JSON.stringify({ ...current, lifecycle: [...lifecycle, JSON.parse(serialized)].slice(-100) });
  }

  function confirmEntry(id, { price, at, evidence }) {
    if (!finitePositive(price) || !Number.isSafeInteger(at) || at <= 0) {
      throw new TypeError('实际入场价格和毫秒时间戳必须有效。');
    }
    const conn = connection();
    conn.exec('BEGIN IMMEDIATE');
    try {
      const row = get(id);
      if (!row) throw new Error('信号不存在。');
      if (row.status !== 'waiting_entry') throw new Error('只有等待入场的信号可以确认入场。');
      if (at <= row.generated_at) throw new Error('入场时间必须晚于信号生成时间。');

      const inZone = row.side === 'long'
        ? price >= row.trigger_price
        : price <= row.trigger_price;

      if (!inZone) throw new Error('价格尚未满足信号触发价，不能确认入场。');

      const evidenceJson = lifecycleEvidence(row, evidence);
      conn.prepare(`
        UPDATE signals SET status='entered',entry_price=?,entry_at=?,evidence_json=?,updated_at=?
        WHERE id=? AND status='waiting_entry'
      `).run(price, at, evidenceJson, Date.now(), id);

      conn.exec('COMMIT');
      return get(id);
    } catch (error) {
      conn.exec('ROLLBACK');
      throw error;
    }
  }

  function settle(id, { result, price, at, reason, evidence }) {
    if (!['won', 'lost'].includes(result)) throw new TypeError('结算结果只能是 won 或 lost。');
    if (!finitePositive(price) || !Number.isSafeInteger(at) || at <= 0) {
      throw new TypeError('结算价格和毫秒整数时间戳必须有效。');
    }

    const conn = connection();
    conn.exec('BEGIN IMMEDIATE');
    try {
      const row = get(id);
      if (!row) throw new Error('信号不存在。');
      if (row.status !== 'entered') throw new Error('只有已确认入场的信号可以结算。');
      if (at <= row.entry_at) throw new Error('结算时间必须晚于实际入场时间。');

      const targetReached = row.side === 'long'
        ? price >= row.target_price
        : price <= row.target_price;
      const stopReached = row.side === 'long'
        ? price <= row.invalidation_price
        : price >= row.invalidation_price;

      if (result === 'won' && !targetReached) throw new Error('价格未达到目标位，不能登记胜出。');
      if (result === 'lost' && !stopReached) throw new Error('价格未达到止损位，不能登记失败。');

      const evidenceJson = lifecycleEvidence(row, evidence);
      conn.prepare(`
        UPDATE signals SET status=?,exit_price=?,settled_at=?,
        result_reason=?,evidence_json=?,updated_at=? WHERE id=? AND status='entered'
      `).run(result, price, at, String(reason || ''), evidenceJson, Date.now(), id);

      conn.exec('COMMIT');
      return get(id);
    } catch (error) {
      conn.exec('ROLLBACK');
      throw error;
    }
  }

  function markAmbiguous(id, { at, reason, evidence } = {}) {
    if (!Number.isSafeInteger(at) || at <= 0) {
      throw new TypeError('模糊结果时间必须是有效的毫秒整数时间戳。');
    }

    const conn = connection();
    conn.exec('BEGIN IMMEDIATE');
    try {
      const row = get(id);
      if (!row) throw new Error('信号不存在。');
      if (!['waiting_entry', 'entered'].includes(row.status)) {
        throw new Error('只有等待入场或已入场的信号可以标记为 ambiguous。');
      }

      const baseTime = row.status === 'entered' ? row.entry_at : row.generated_at;
      if (at <= baseTime) throw new Error('模糊结果时间必须晚于信号生成或入场时间。');

      const evidenceJson = lifecycleEvidence(row, evidence);
      conn.prepare(`
        UPDATE signals SET status='ambiguous',settled_at=?,
        result_reason=?,evidence_json=?,updated_at=? WHERE id=? AND status=?
      `).run(at, String(reason || '行情结果无法可靠判定。'), evidenceJson, Date.now(), id, row.status);

      conn.exec('COMMIT');
      return get(id);
    } catch (error) {
      conn.exec('ROLLBACK');
      throw error;
    }
  }

  function markUnentered(id, status, { evidence } = {}) {
    if (!['expired', 'untriggered', 'data_gap', 'ambiguous'].includes(status)) {
      throw new TypeError('无效的未入场结束状态。');
    }
    const row = get(id);
    if (!row || row.status !== 'waiting_entry') {
      throw new Error('信号不存在或已经离开等待入场状态。');
    }
    const evidenceJson = lifecycleEvidence(row, evidence);
    const result = connection().prepare(`
      UPDATE signals SET status=?,evidence_json=?,updated_at=?
      WHERE id=? AND status='waiting_entry'
    `).run(status, evidenceJson, Date.now(), id);
    if (!result.changes) throw new Error('信号状态已被其他操作更新。');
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


  function recordRejection({ signal, httpStatus, reason } = {}) {
    if (!Number.isInteger(httpStatus) || httpStatus < 400 || httpStatus > 599) {
      throw new TypeError('拒绝审计 HTTP 状态码无效。');
    }
    if (!signal || typeof signal !== 'object' || Array.isArray(signal)) {
      throw new TypeError('拒绝审计必须包含信号对象。');
    }

    const clip = value => String(value ?? '').slice(0, 1000);
    const payload = {
      id: clip(signal.id),
      symbol: clip(signal.symbol),
      interval: clip(signal.interval),
      side: clip(signal.side),
      family: clip(signal.family),
      score: Number.isFinite(signal.score) ? signal.score : null,
      coveragePct: Number.isFinite(signal.coveragePct) ? signal.coveragePct : null,
      triggerPrice: Number.isFinite(signal.triggerPrice) ? signal.triggerPrice : null,
      invalidationPrice: Number.isFinite(signal.invalidationPrice) ? signal.invalidationPrice : null,
      targetPrice: Number.isFinite(signal.targetPrice) ? signal.targetPrice : null,
      riskReward: Number.isFinite(signal.riskReward) ? signal.riskReward : null,
      asOf: Number.isSafeInteger(signal.asOf) ? signal.asOf : null,
      reasons: Array.isArray(signal.reasons) ? signal.reasons.slice(0, 12).map(clip) : [],
      warnings: Array.isArray(signal.warnings) ? signal.warnings.slice(0, 12).map(clip) : [],
    };

    const db = connection();
    const signalId = payload.id || 'unknown';
    const idempotencyKey = payload.id
      ? `signal:${payload.id}`
      : `request:${randomUUID()}`;
    const rejectionReason = clip(reason) || '服务端拒绝，未提供具体原因。';
    const payloadJson = JSON.stringify(payload);

    function returnIfIdentical(existing) {
      if (
        existing.http_status !== httpStatus ||
        existing.reason !== rejectionReason ||
        existing.payload_json !== payloadJson
      ) {
        const error = new Error(
          `拒绝审计 ID 冲突：${signalId} 已存在，但信号内容或拒绝信息不同。`
        );
        error.code = 'REJECTION_ID_CONFLICT';
        throw error;
      }
      return decodeRejection(existing);
    }

    let existing = db.prepare(`
      SELECT * FROM rejected_signals WHERE idempotency_key = ?
    `).get(idempotencyKey);

    if (existing) return returnIfIdentical(existing);

    function returnIfLegacyCompatible(existing) {
      if (existing.http_status !== httpStatus) {
        const error = new Error(
          `拒绝审计 ID 冲突：${signalId} 已存在，但信号内容或拒绝信息不同。`
        );
        error.code = 'REJECTION_ID_CONFLICT';
        throw error;
      }

      let legacyPayload;
      try {
        legacyPayload = JSON.parse(existing.payload_json);
      } catch {
        const error = new Error(
          `拒绝审计 ID 冲突：${signalId} 的历史审计内容无法验证。`
        );
        error.code = 'REJECTION_ID_CONFLICT';
        throw error;
      }

      // Older payloads legitimately lack fields added by newer releases.
      // Compare every identity field that the legacy row actually recorded;
      // preserve its historical reason and payload instead of rewriting it.
      const identityFields = [
        'id', 'symbol', 'interval', 'side', 'family', 'score',
        'coveragePct', 'triggerPrice', 'invalidationPrice', 'targetPrice',
        'riskReward', 'asOf', 'reasons', 'warnings',
      ];
      const identityMatches = legacyPayload &&
        typeof legacyPayload === 'object' &&
        !Array.isArray(legacyPayload) &&
        identityFields.every(field =>
          !Object.hasOwn(legacyPayload, field) ||
          JSON.stringify(legacyPayload[field]) === JSON.stringify(payload[field])
        );

      if (!identityMatches) {
        const error = new Error(
          `拒绝审计 ID 冲突：${signalId} 已存在，但信号内容或拒绝信息不同。`
        );
        error.code = 'REJECTION_ID_CONFLICT';
        throw error;
      }

      return decodeRejection(existing);
    }

    // 兼容升级前已存在的同一信号拒绝记录。
    const legacy = payload.id
      ? db.prepare(`
          SELECT * FROM rejected_signals
          WHERE signal_id = ? AND idempotency_key LIKE 'legacy:%'
          ORDER BY rejected_at DESC LIMIT 1
        `).get(signalId)
      : null;

    if (legacy) {
      // Validate before changing the legacy key so a conflicting retry cannot
      // mutate or strand the original historical audit.
      returnIfLegacyCompatible(legacy);
      db.prepare(`
        UPDATE rejected_signals
        SET idempotency_key = ?
        WHERE rejection_id = ?
      `).run(idempotencyKey, legacy.rejection_id);

      existing = db.prepare(`
        SELECT * FROM rejected_signals WHERE idempotency_key = ?
      `).get(idempotencyKey);

      if (existing) return decodeRejection(existing);
    }

    const row = {
    rejection_id: randomUUID(),
    signal_id: signalId,
    idempotency_key: idempotencyKey,
    symbol: payload.symbol || 'UNKNOWN',
    interval: payload.interval || 'unknown',
    side: payload.side || 'unknown',
    family: payload.family || 'unknown',
    score: payload.score,
    rejected_at: Date.now(),
    http_status: httpStatus,
    reason: rejectionReason,
    payload_json: payloadJson,
  };

  db.prepare(`
    INSERT OR IGNORE INTO rejected_signals (
      rejection_id,signal_id,idempotency_key,symbol,interval,side,family,score,
      rejected_at,http_status,reason,payload_json
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    row.rejection_id, row.signal_id, row.idempotency_key,
    row.symbol, row.interval, row.side, row.family, row.score,
    row.rejected_at, row.http_status, row.reason, row.payload_json
  );

  const saved = db.prepare(`
    SELECT * FROM rejected_signals WHERE idempotency_key = ?
  `).get(idempotencyKey);

  if (!saved) throw new Error('拒绝审计记录写入后无法读取。');
  return returnIfIdentical(saved);
  }

  function decodeRejection(row) {
    if (!row) return null;
    const { payload_json, ...fields } = row;
    return { ...fields, payload: JSON.parse(payload_json) };
  }

  function listRejections({ limit = 100 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw new RangeError('拒绝审计 limit 必须是 1 至 1000。');
    }
    return connection().prepare(`
      SELECT * FROM rejected_signals
      ORDER BY rejected_at DESC
      LIMIT ?
    `).all(limit).map(decodeRejection);
  }

  function rejectionStats() {
    const row = connection().prepare(`
      SELECT COUNT(*) AS total,
        SUM(CASE WHEN http_status BETWEEN 400 AND 499 THEN 1 ELSE 0 END) AS client_errors,
        SUM(CASE WHEN http_status BETWEEN 500 AND 599 THEN 1 ELSE 0 END) AS server_errors
      FROM rejected_signals
    `).get();
    return {
      total: row.total || 0,
      clientErrors: row.client_errors || 0,
      serverErrors: row.server_errors || 0,
    };
  }

  function stats() {
    const row = connection().prepare(`
      SELECT
        COUNT(*) AS published,
        SUM(CASE WHEN status IN ('entered','won','lost') OR (status='ambiguous' AND entry_price IS NOT NULL) THEN 1 ELSE 0 END) AS triggered,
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

  function backup({ directory = defaultBackupDirectory() } = {}) {
    const conn = connection();
    const targetDirectory = resolve(directory);
    mkdirSync(targetDirectory, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const sourceName = basename(filename === ':memory:' ? 'short-term-signals' : filename, extname(filename));
    const target = join(
      targetDirectory,
      `${sourceName}-${stamp}-${randomUUID()}.sqlite`
    );

    // Reserve a new, private file first. Never overwrite an earlier backup.
    const fd = openSync(target, 'wx', 0o600);
    closeSync(fd);
    try {
      conn.prepare(`VACUUM INTO ${sqlString(target)}`).run();
      chmodSync(target, 0o600);
      const verified = inspectDatabaseFile(target);
      const liveCounts = {
        signals: conn.prepare('SELECT COUNT(*) AS n FROM signals').get().n,
        rejections: conn.prepare('SELECT COUNT(*) AS n FROM rejected_signals').get().n,
      };
      if (
        verified.counts.signals !== liveCounts.signals ||
        verified.counts.rejections !== liveCounts.rejections
      ) {
        throw new Error('备份记录数量与当前账本不一致。');
      }
      return { ...verified, createdAt: Date.now() };
    } catch (error) {
      try { unlinkSync(target); } catch {}
      throw error;
    }
  }

  function verifyBackup(path) {
    if (typeof path !== 'string' || !path.trim()) {
      throw new TypeError('必须提供备份文件路径。');
    }
    return inspectDatabaseFile(path);
  }

  function restoreBackup({ source, directory = defaultRecoveryDirectory() } = {}) {
    const verifiedSource = verifyBackup(source);
    const targetDirectory = resolve(directory);
    mkdirSync(targetDirectory, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const target = join(
      targetDirectory,
      `recovered-${stamp}-${randomUUID()}.sqlite`
    );

    // Recovery always creates a separate file; the active ledger is untouched.
    copyFileSync(verifiedSource.path, target, require('node:fs').constants.COPYFILE_EXCL);
    try {
      chmodSync(target, 0o600);
      const restored = inspectDatabaseFile(target);
      if (
        restored.sha256 !== verifiedSource.sha256 ||
        restored.counts.signals !== verifiedSource.counts.signals ||
        restored.counts.rejections !== verifiedSource.counts.rejections
      ) {
        throw new Error('恢复副本校验失败，原账本未被修改。');
      }
      return { ...restored, restoredFrom: verifiedSource.path, createdAt: Date.now() };
    } catch (error) {
      try { unlinkSync(target); } catch {}
      throw error;
    }
  }

  return {
    publish, get, confirmEntry, settle, markAmbiguous, markUnentered, list, stats,
    recordRejection, listRejections, rejectionStats,
    backup, verifyBackup, restoreBackup,
    close() {
      if (closed) return;
      closed = true;
      db?.close();
      db = undefined;
    },
  };
}
