import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const terminal = new Set([
  'won', 'lost', 'expired', 'untriggered', 'data_gap', 'ambiguous', 'filtered', 'observe',
]);

const validSides = new Set(['long', 'short']);

/** Keep every candidate-ingestion path aligned with the scanner's readiness contract. */
export function candidateInitialLedgerStatus({ candidateStatus, entryStatus, ageSeconds, staleAfter }) {
  if (candidateStatus === 'filtered') return 'filtered';
  if (!Number.isFinite(ageSeconds) || ageSeconds < 0 ||
      !Number.isFinite(staleAfter) || staleAfter <= 0) {
    throw new TypeError('候选新鲜度参数无效。');
  }
  if (!['observe', 'waiting', 'ready'].includes(entryStatus)) {
    throw new TypeError('候选入场准备状态无效。');
  }
  if (ageSeconds > staleAfter) return 'expired';
  return entryStatus === 'ready' ? 'waiting_entry' : 'observe';
}

/** Candidate asOf is an exchange candle timestamp in seconds; persist it as event time. */
export function candidateGeneratedAt(asOf) {
  if (!finitePositive(asOf)) throw new TypeError('候选行情时间必须是有效的Unix秒时间戳。');
  return Math.round(asOf * 1000);
}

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


const MIN_EXECUTABLE_RISK_REWARD = 2;

function signalRiskReward(signal) {
  const risk = signal.side === 'long'
    ? signal.triggerPrice - signal.invalidationPrice
    : signal.invalidationPrice - signal.triggerPrice;
  const reward = signal.side === 'long'
    ? signal.targetPrice - signal.triggerPrice
    : signal.triggerPrice - signal.targetPrice;
  return risk > 0 && reward > 0 ? reward / risk : 0;
}

function entryRiskReward(row, price) {
  const reward = row.side === 'long'
    ? row.target_price - price
    : price - row.target_price;
  const risk = row.side === 'long'
    ? price - row.invalidation_price
    : row.invalidation_price - price;
  return risk > 0 ? reward / risk : 0;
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

/** Resolve durable signal-ledger storage and safely migrate the legacy cache DB once. */
export function resolveShortTermSignalLedgerPath({ env = process.env, home = homedir() } = {}) {
  if (typeof env.TREND_SIGNAL_LEDGER_PATH === 'string' && env.TREND_SIGNAL_LEDGER_PATH.trim()) {
    return env.TREND_SIGNAL_LEDGER_PATH.trim();
  }

  const stateBase = env.XDG_STATE_HOME || join(home, '.local', 'state');
  const target = join(stateBase, 'TrendWorkbench', 'short-term-signals-v1.sqlite');
  if (existsSync(target)) return target;

  const cacheBase = env.XDG_CACHE_HOME || join(home, '.cache');
  const legacy = join(cacheBase, 'TrendWorkbench', 'short-term-signals-v1.sqlite');
  if (!existsSync(legacy)) return target;

  const temporary = `${target}.migrating-${process.pid}`;
  let sourceDb;
  try {
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    const { DatabaseSync } = require('node:sqlite');
    sourceDb = new DatabaseSync(legacy);
    sourceDb.exec('PRAGMA busy_timeout=2000;');
    const checkpoint = sourceDb.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    if (checkpoint?.busy) throw new Error('Legacy signal ledger is busy; keep using its existing path.');
    sourceDb.close();
    sourceDb = undefined;

    copyFileSync(legacy, temporary, 0);
    const verificationDb = new DatabaseSync(temporary);
    const integrity = verificationDb.prepare('PRAGMA integrity_check').get();
    verificationDb.close();
    if (integrity?.integrity_check !== 'ok') throw new Error('Migrated signal ledger integrity check failed.');

    renameSync(temporary, target);
    return target;
  } catch {
    try { sourceDb?.close(); } catch {}
    try { rmSync(temporary, { force: true }); } catch {}
    // Never block startup or abandon existing records if migration cannot be verified.
    return legacy;
  }
}

function defaultPath() {
  return resolveShortTermSignalLedgerPath();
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

      CREATE TABLE IF NOT EXISTS signal_rejections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        signal_json TEXT NOT NULL,
        http_status INTEGER NOT NULL,
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS signal_rejections_created
      ON signal_rejections(created_at DESC, id DESC);

      CREATE INDEX IF NOT EXISTS signal_rejections_status
      ON signal_rejections(http_status, created_at DESC);
    `);
    return db;
  }

  function get(id) {
    return decode(connection().prepare(
      'SELECT * FROM signals WHERE id=?'
    ).get(id));
  }

  function publish(signal, initialStatus = 'waiting_entry', initialReason = '') {
    validateSignal(signal);
    if (!['waiting_entry', 'filtered', 'expired', 'observe'].includes(initialStatus)) {
      throw new TypeError('无效的信号初始状态。');
    }
    const verifiedRiskReward = signalRiskReward(signal);
    const evidence = signal.evidence && typeof signal.evidence === 'object' && !Array.isArray(signal.evidence)
      ? { ...signal.evidence, verifiedRiskReward, ...(initialStatus === 'expired' ? { expiredOnArrival: true } : {}) }
      : { verifiedRiskReward, ...(initialStatus === 'expired' ? { expiredOnArrival: true } : {}) };
    const warnings = Array.isArray(signal.warnings) ? [...signal.warnings] : [];
    const reportedRiskReward = evidence.riskReward;
    const riskRewardMismatch = Number.isFinite(reportedRiskReward)
      && Math.abs(reportedRiskReward - verifiedRiskReward) > 1e-6;
    const belowMinimumRiskReward = verifiedRiskReward + 1e-9 < MIN_EXECUTABLE_RISK_REWARD;
    if (belowMinimumRiskReward) warnings.push('账本复核实际盈亏比低于2R，候选已过滤。');
    if (riskRewardMismatch) warnings.push('候选报告盈亏比与价格区间计算不一致，候选已过滤。');
    if (initialStatus !== 'filtered' && (belowMinimumRiskReward || riskRewardMismatch)) {
      initialStatus = 'filtered';
      initialReason = belowMinimumRiskReward
        ? `账本复核实际盈亏比仅${verifiedRiskReward.toFixed(2)}R，低于2R最低门槛。`
        : '候选报告盈亏比与触发、止损、目标价格不一致。';
    }
    const conn = connection();
    const now = Date.now();

    conn.prepare(`
      INSERT OR IGNORE INTO signals (
        id,symbol,interval,side,family,score,generated_at,
        trigger_price,invalidation_price,target_price,status,result_reason,
        evidence_json,warnings_json,created_at,updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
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
      initialStatus,
      String(initialReason || ''),
      JSON.stringify(evidence),
      JSON.stringify(warnings),
      now,
      now,
    );

    const inserted = conn.prepare('SELECT changes() AS n').get().n === 1;
    let promoted = false;
    if (!inserted && initialStatus === 'waiting_entry') {
      const existing = get(signal.id);
      const promotable = existing?.status === 'observe'
        || (existing?.status === 'filtered' && existing.evidence?.candidateStatus === 'filtered');
      if (promotable) {
        const promotionEvidence = {
          ...evidence,
          firstObservation: {
            status: existing.status,
            triggerPrice: existing.trigger_price,
            invalidationPrice: existing.invalidation_price,
            targetPrice: existing.target_price,
            evidence: existing.evidence,
            warnings: existing.warnings,
            createdAt: existing.created_at,
          },
          promotedAt: now,
        };
        const update = conn.prepare(`
          UPDATE signals SET status='waiting_entry',score=?,trigger_price=?,invalidation_price=?,
            target_price=?,result_reason='',evidence_json=?,warnings_json=?,updated_at=?
          WHERE id=? AND status IN ('observe','filtered')
        `).run(
          Number.isFinite(signal.score) ? signal.score : 0,
          signal.triggerPrice,
          signal.invalidationPrice,
          signal.targetPrice,
          JSON.stringify(promotionEvidence),
          JSON.stringify(warnings),
          now,
          signal.id,
        );
        promoted = update.changes === 1;
      }
    }
    return { record: get(signal.id), inserted, promoted };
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
      if (entryRiskReward(row, price) + 1e-9 < MIN_EXECUTABLE_RISK_REWARD) {
        throw new Error('实际入场盈亏比低于2R，禁止追价。');
      }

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

  function markUnentered(id, status, reason = '') {
    if (!['expired', 'untriggered', 'data_gap', 'ambiguous'].includes(status)) {
      throw new TypeError('无效的未入场结束状态。');
    }
    const result = connection().prepare(`
      UPDATE signals SET status=?,result_reason=?,updated_at=?
      WHERE id=? AND status='waiting_entry'
    `).run(status, String(reason || ''), Date.now(), id);
    if (!result.changes) throw new Error('信号不存在或已经离开等待入场状态。');
    return get(id);
  }

  function finishEntered(id, status, { price = null, at, reason = '' }) {
    if (!['expired', 'data_gap', 'ambiguous'].includes(status)) {
      throw new TypeError('无效的已入场结束状态。');
    }
    if (price !== null && !finitePositive(price)) throw new TypeError('退出价格无效。');
    if (!Number.isFinite(at) || at <= 0) throw new TypeError('结束时间无效。');
    const result = connection().prepare(`
      UPDATE signals SET status=?,exit_price=?,settled_at=?,
        result_reason=?,updated_at=?
      WHERE id=? AND status='entered'
    `).run(status, price, at, String(reason || ''), Date.now(), id);
    if (!result.changes) throw new Error('信号不存在或已经离开持仓状态。');
    return get(id);
  }

  function markAmbiguous(id, { at, reason = '行情结果无法可靠判定。' } = {}) {
    if (!Number.isFinite(at) || at <= 0) throw new TypeError('结束时间无效。');
    const row = get(id);
    if (!row) throw new Error('信号不存在。');
    if (row.status === 'waiting_entry') return markUnentered(id, 'ambiguous', reason);
    if (row.status === 'entered') return finishEntered(id, 'ambiguous', { at, reason });
    throw new Error('只有等待入场或已确认入场的信号可以标记为结果不确定。');
  }

  function saveProgress(id, evidence) {
    connection().prepare(
      'UPDATE signals SET evidence_json=?,updated_at=? WHERE id=?'
    ).run(JSON.stringify(evidence), Date.now(), id);
  }

  function advance(id, candles) {
    let row = get(id);
    if (!row || !['waiting_entry', 'entered'].includes(row.status)) return row;
    if (!Array.isArray(candles)) throw new TypeError('推进信号需要K线数组。');
    const step = row.interval === '5m' ? 300 : 900;
    const evidence = row.evidence && typeof row.evidence === 'object'
      ? { ...row.evidence } : {};
    let lastTime = Number(evidence.lastEvaluatedBarTime ?? evidence.asOf ?? row.generated_at / 1000);
    let barsToEntry = Number(evidence.barsToEntry) || 0;
    let barsAfterEntry = Number(evidence.barsAfterEntry) || 0;
    const closedBars = candles.filter(bar => bar && bar.closed === true);
    const malformedBar = closedBars.find(bar =>
      !finitePositive(bar.time) ||
      (bar.time > lastTime && (
        ![bar.open, bar.high, bar.low, bar.close].every(finitePositive) ||
        bar.high < Math.max(bar.open, bar.close, bar.low) ||
        bar.low > Math.min(bar.open, bar.close, bar.high)
      ))
    );
    if (malformedBar) {
      evidence.processingWarning = {
        phase: 'validate',
        candleTime: finitePositive(malformedBar.time) ? malformedBar.time : null,
        reason: '已收盘K线OHLC数据无效；本轮暂停推进，等待数据修复后重试。',
      };
      saveProgress(id, evidence);
      return get(id);
    }
    delete evidence.processingWarning;
    const bars = closedBars
      .filter(bar => finitePositive(bar.time) && bar.time > lastTime)
      .sort((a, b) => a.time - b.time);

    for (const bar of bars) {
      if (bar.time <= lastTime) continue;
      const delta = bar.time - lastTime;
      if (lastTime > 0 && Math.abs(delta - step) > 5) {
        evidence.lastEvaluatedBarTime = bar.time;
        saveProgress(id, evidence);
        if (row.status === 'waiting_entry') {
          return markUnentered(id, 'data_gap', '后续已收盘K线存在时间缺口，无法可靠判断是否触发。');
        }
        return finishEntered(id, 'data_gap', {
          at: bar.time * 1000,
          reason: '后续已收盘K线存在时间缺口，无法可靠结算。',
        });
      }

      const triggerTouched = row.side === 'long'
        ? bar.low <= row.trigger_price && bar.high >= row.trigger_price
        : bar.high >= row.trigger_price && bar.low <= row.trigger_price;
      const stopTouched = row.side === 'long'
        ? bar.low <= row.invalidation_price
        : bar.high >= row.invalidation_price;
      const targetTouched = row.side === 'long'
        ? bar.high >= row.target_price
        : bar.low <= row.target_price;
      const at = bar.time * 1000;

      if (row.status === 'waiting_entry') {
        barsToEntry++;
        if (triggerTouched && (stopTouched || targetTouched)) {
          evidence.lastEvaluatedBarTime = bar.time;
          evidence.barsToEntry = barsToEntry;
          saveProgress(id, evidence);
          return markUnentered(id, 'ambiguous', '同一根K线同时触及入场触发与止损/目标，无法确认先后顺序。');
        }
        if (stopTouched || targetTouched) {
          evidence.lastEvaluatedBarTime = bar.time;
          evidence.barsToEntry = barsToEntry;
          saveProgress(id, evidence);
          return markUnentered(id, 'untriggered', '价格先触及失效或目标位，入场触发未能有效成立。');
        }
        if (triggerTouched) {
          const fill = row.side === 'long'
            ? Math.max(row.trigger_price, bar.open)
            : Math.min(row.trigger_price, bar.open);
          const fillRiskReward = entryRiskReward(row, fill);
          if (fillRiskReward + 1e-9 < MIN_EXECUTABLE_RISK_REWARD) {
            evidence.lastEvaluatedBarTime = bar.time;
            evidence.barsToEntry = barsToEntry;
            evidence.rejectedEntryPrice = fill;
            evidence.rejectedEntryRiskReward = fillRiskReward;
            saveProgress(id, evidence);
            return markUnentered(id, 'untriggered', '触发K线跳空导致实际盈亏比低于2R，放弃追价。');
          }
          row = confirmEntry(id, { price: fill, at });
          barsAfterEntry = 0;
        } else if (barsToEntry >= 2) {
          evidence.lastEvaluatedBarTime = bar.time;
          evidence.barsToEntry = barsToEntry;
          saveProgress(id, evidence);
          return markUnentered(id, 'untriggered', '两根后续已收盘K线内未触及入场触发价。');
        }
      } else {
        barsAfterEntry++;
        if (stopTouched && targetTouched) {
          evidence.lastEvaluatedBarTime = bar.time;
          evidence.barsAfterEntry = barsAfterEntry;
          saveProgress(id, evidence);
          return finishEntered(id, 'ambiguous', {
            at,
            reason: '同一根已收盘K线同时触及止损和目标，无法确认先后顺序。',
          });
        }
        if (stopTouched) {
          const stopFill = row.side === 'long'
            ? (bar.open <= row.invalidation_price ? bar.open : row.invalidation_price)
            : (bar.open >= row.invalidation_price ? bar.open : row.invalidation_price);
          evidence.lastEvaluatedBarTime = bar.time;
          evidence.barsAfterEntry = barsAfterEntry;
          saveProgress(id, evidence);
          return settle(id, {
            result: 'lost', price: stopFill, at,
            reason: '后续已收盘K线触及结构失效止损位。',
          });
        }
        if (targetTouched) {
          evidence.lastEvaluatedBarTime = bar.time;
          evidence.barsAfterEntry = barsAfterEntry;
          saveProgress(id, evidence);
          return settle(id, {
            result: 'won', price: row.target_price, at,
            reason: '后续已收盘K线触及计划目标位。',
          });
        }
        if (barsAfterEntry >= 12) {
          evidence.lastEvaluatedBarTime = bar.time;
          evidence.barsAfterEntry = barsAfterEntry;
          saveProgress(id, evidence);
          return finishEntered(id, 'expired', {
            price: bar.close, at,
            reason: '入场后12根已收盘K线均未触及止盈或止损，按期结束样本。',
          });
        }
      }

      lastTime = bar.time;
      evidence.lastEvaluatedBarTime = lastTime;
      evidence.barsToEntry = barsToEntry;
      evidence.barsAfterEntry = barsAfterEntry;
      saveProgress(id, evidence);
      row = get(id);
      if (!row || !['waiting_entry', 'entered'].includes(row.status)) return row;
    }
    return get(id);
  }

  function advanceAll(symbol, interval, candles, { source, venue } = {}) {
    if (typeof symbol !== 'string' || !symbol || !['5m', '15m'].includes(interval)) {
      throw new TypeError('信号推进标的或周期无效。');
    }
    if (source !== undefined && (typeof source !== 'string' || !source)) {
      throw new TypeError('信号推进来源无效。');
    }
    if (venue !== undefined && !['binance', 'okx'].includes(venue)) {
      throw new TypeError('信号推进交易所无效。');
    }
    const rows = connection().prepare(`
      SELECT * FROM signals
      WHERE symbol=? AND interval=? AND status IN ('waiting_entry','entered')
      ORDER BY generated_at ASC
    `).all(symbol, interval).map(decode);
    return rows
      .filter(row => (source === undefined || row.evidence?.source === source) &&
        (venue === undefined || row.evidence?.venue === venue))
      .map(row => advance(row.id, candles));
  }

  function recordRejection({ signal, httpStatus, reason }) {
    if (!signal || typeof signal !== 'object' || Array.isArray(signal)) {
      throw new TypeError('缺少有效的 signal 对象。');
    }
    if (!Number.isInteger(httpStatus) || httpStatus < 400 || httpStatus > 599) {
      throw new TypeError('httpStatus 必须是 400 至 599 的整数。');
    }
    if (typeof reason !== 'string' || reason.length > 2000) {
      throw new TypeError('reason 必须是最多 2000 字符的字符串。');
    }
    let signalJson;
    try {
      signalJson = JSON.stringify(signal);
    } catch {
      throw new TypeError('signal 对象无法序列化。');
    }
    if (typeof signalJson !== 'string') throw new TypeError('signal 对象无法序列化。');
    const createdAt = Date.now();
    const result = connection().prepare(`
      INSERT INTO signal_rejections(signal_json,http_status,reason,created_at)
      VALUES(?,?,?,?)
    `).run(signalJson, httpStatus, reason, createdAt);
    return {
      id: Number(result.lastInsertRowid),
      signal: JSON.parse(signalJson),
      httpStatus,
      reason,
      createdAt,
    };
  }

  function listRejections({ limit = 100 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw new RangeError('拒绝记录数量必须是 1 至 1000。');
    }
    return connection().prepare(`
      SELECT id,signal_json,http_status,reason,created_at
      FROM signal_rejections
      ORDER BY created_at DESC,id DESC
      LIMIT ?
    `).all(limit).map(row => ({
      id: row.id,
      signal: JSON.parse(row.signal_json),
      httpStatus: row.http_status,
      reason: row.reason,
      createdAt: row.created_at,
    }));
  }

  function rejectionStats() {
    const row = connection().prepare(`
      SELECT COUNT(*) AS total,
        SUM(CASE WHEN http_status BETWEEN 400 AND 499 THEN 1 ELSE 0 END) AS http4xx,
        SUM(CASE WHEN http_status BETWEEN 500 AND 599 THEN 1 ELSE 0 END) AS http5xx
      FROM signal_rejections
    `).get();
    const grouped = connection().prepare(`
      SELECT http_status,COUNT(*) AS count
      FROM signal_rejections
      GROUP BY http_status
      ORDER BY http_status
    `).all();
    return {
      total: row.total || 0,
      http4xx: row.http4xx || 0,
      http5xx: row.http5xx || 0,
      byHttpStatus: Object.fromEntries(grouped.map(item => [String(item.http_status), item.count])),
    };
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
        SUM(CASE WHEN entry_at IS NOT NULL THEN 1 ELSE 0 END) AS triggered,
        SUM(CASE WHEN status='won' THEN 1 ELSE 0 END) AS wins,
        SUM(CASE WHEN status='lost' THEN 1 ELSE 0 END) AS losses,
        SUM(CASE WHEN status='waiting_entry' THEN 1 ELSE 0 END) AS waiting_entry,
        SUM(CASE WHEN status='entered' THEN 1 ELSE 0 END) AS pending_settlement,
        SUM(CASE WHEN status='expired' THEN 1 ELSE 0 END) AS expired,
        SUM(CASE WHEN status='untriggered' THEN 1 ELSE 0 END) AS untriggered,
        SUM(CASE WHEN status='data_gap' THEN 1 ELSE 0 END) AS data_gap,
        SUM(CASE WHEN status='ambiguous' THEN 1 ELSE 0 END) AS ambiguous,
        SUM(CASE WHEN status='filtered' THEN 1 ELSE 0 END) AS filtered,
        SUM(CASE WHEN status='observe' THEN 1 ELSE 0 END) AS observe,
        SUM(CASE WHEN status='expired' AND entry_at IS NULL AND (json_extract(evidence_json,'$.expiredOnArrival')=1 OR result_reason LIKE '%首次写入账本时已超过两个周期的观察窗口%') THEN 1 ELSE 0 END) AS expired_unentered,
        SUM(CASE WHEN status='data_gap' AND entry_at IS NULL THEN 1 ELSE 0 END) AS data_gap_unentered,
        SUM(CASE WHEN status='ambiguous' AND entry_at IS NULL THEN 1 ELSE 0 END) AS ambiguous_unentered
      FROM signals
    `).get();

    const published = row.published || 0;
    const triggered = row.triggered || 0;
    const wins = row.wins || 0;
    const losses = row.losses || 0;
    const decided = wins + losses;
    const filtered = row.filtered || 0;
    const observe = row.observe || 0;
    const expired = row.expired || 0;
    const unknownUnentered = (row.data_gap_unentered || 0) + (row.ambiguous_unentered || 0);
    const eligible = Math.max(0, published - filtered - observe - (row.expired_unentered || 0) - unknownUnentered);

    return {
      published,
      eligible,
      filtered,
      observe,
      triggered,
      wins,
      losses,
      waitingEntry: row.waiting_entry || 0,
      pendingSettlement: row.pending_settlement || 0,
      expired,
      untriggered: row.untriggered || 0,
      dataGap: row.data_gap || 0,
      ambiguous: row.ambiguous || 0,
      triggerRatePct: eligible ? triggered / eligible * 100 : null,
      winRatePct: decided ? wins / decided * 100 : null,
      winRateSampleSize: decided,
    };
  }

  return {
    publish, get, confirmEntry, settle, markUnentered, markAmbiguous, advance, advanceAll, list, stats, recordRejection, listRejections, rejectionStats,
    close() {
      if (closed) return;
      closed = true;
      db?.close();
      db = undefined;
    },
  };
}
