import { mkdirSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { DEFAULT_PAPER_RISK_SETTINGS, evaluatePaperRisk } from './short-term-paper-risk.mjs';

const require = createRequire(import.meta.url);
const positive = value => Number.isFinite(value) && value > 0;
const defaultPath = () => join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'),
  'TrendWorkbench', 'paper-trading-v1.sqlite');

function decodePosition(row) {
  if (!row) return null;
  const { evidence_json, ...fields } = row;
  return { ...fields, evidence: JSON.parse(evidence_json) };
}

export function createShortTermPaperLedger({
  filename = defaultPath(),
  initialEquity = 10_000,
  settings = DEFAULT_PAPER_RISK_SETTINGS,
  now = Date.now,
} = {}) {
  if (!positive(initialEquity)) throw new TypeError('模拟账户初始资金必须为正数。');
  let db;
  let closed = false;

  function connection() {
    if (closed) throw new Error('模拟账户已经关闭。');
    if (db) return db;
    if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(filename);
    db.exec(`
      PRAGMA busy_timeout=2000;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS paper_account (
        id INTEGER PRIMARY KEY CHECK(id=1),
        initial_equity REAL NOT NULL,
        equity REAL NOT NULL,
        peak_equity REAL NOT NULL,
        daily_start_equity REAL NOT NULL,
        daily_realized_pnl REAL NOT NULL,
        daily_date TEXT NOT NULL,
        settings_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS paper_positions (
        signal_id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        interval TEXT NOT NULL,
        side TEXT NOT NULL,
        status TEXT NOT NULL,
        signal_result TEXT,
        reference_entry_price REAL NOT NULL,
        entry_price REAL NOT NULL,
        stop_price REAL NOT NULL,
        target_price REAL NOT NULL,
        quantity REAL NOT NULL,
        notional_usd REAL NOT NULL,
        risk_amount REAL NOT NULL,
        entry_fee REAL NOT NULL,
        mark_price REAL,
        mark_time INTEGER,
        unrealized_pnl REAL,
        daily_mark_pnl REAL NOT NULL DEFAULT 0,
        exit_price REAL,
        exit_fee REAL,
        realized_pnl REAL,
        opened_at INTEGER NOT NULL,
        closed_at INTEGER,
        reason TEXT NOT NULL,
        evidence_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS paper_positions_status ON paper_positions(status,opened_at DESC);
      CREATE TABLE IF NOT EXISTS paper_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        signal_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        at INTEGER NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS paper_events_signal ON paper_events(signal_id,id DESC);
    `);
    const positionColumns=new Set(db.prepare('PRAGMA table_info(paper_positions)').all().map(column=>column.name));
    if(!positionColumns.has('mark_price'))db.exec('ALTER TABLE paper_positions ADD COLUMN mark_price REAL');
    if(!positionColumns.has('mark_time'))db.exec('ALTER TABLE paper_positions ADD COLUMN mark_time INTEGER');
    if(!positionColumns.has('unrealized_pnl'))db.exec('ALTER TABLE paper_positions ADD COLUMN unrealized_pnl REAL');
    if(!positionColumns.has('daily_mark_pnl'))db.exec('ALTER TABLE paper_positions ADD COLUMN daily_mark_pnl REAL NOT NULL DEFAULT 0');
    const existing = db.prepare('SELECT id FROM paper_account WHERE id=1').get();
    if (!existing) {
      const stamp = now(), day = new Date(stamp).toISOString().slice(0,10);
      db.prepare(`INSERT INTO paper_account
        (id,initial_equity,equity,peak_equity,daily_start_equity,daily_realized_pnl,daily_date,settings_json,created_at,updated_at)
        VALUES (1,?,?,?,?,?,?,?,?,?)`).run(initialEquity,initialEquity,initialEquity,initialEquity,0,day,
          JSON.stringify(settings),stamp,stamp);
    }
    return db;
  }

  function accountRow(at = now()) {
    const conn = connection();
    let row = conn.prepare('SELECT * FROM paper_account WHERE id=1').get();
    const day = new Date(at).toISOString().slice(0,10);
    if (row.daily_date !== day) {
      const openUnrealized=conn.prepare("SELECT COALESCE(SUM(unrealized_pnl),0) AS n FROM paper_positions WHERE status IN ('open','review')").get().n;
      conn.prepare("UPDATE paper_positions SET daily_mark_pnl=COALESCE(unrealized_pnl,0) WHERE status IN ('open','review')").run();
      conn.prepare(`UPDATE paper_account SET daily_start_equity=equity+?,daily_realized_pnl=0,daily_date=?,updated_at=? WHERE id=1`)
        .run(openUnrealized,day,at);
      row = conn.prepare('SELECT * FROM paper_account WHERE id=1').get();
    }
    return row;
  }

  function recordEvent(signalId,eventType,at,payload) {
    connection().prepare('INSERT INTO paper_events(signal_id,event_type,at,payload_json) VALUES(?,?,?,?)')
      .run(signalId,eventType,at,JSON.stringify(payload??{}));
  }

  function openFromSignal(signal) {
    if (!signal || typeof signal!=='object' || typeof signal.id!=='string' || !signal.id ||
        typeof signal.symbol!=='string' || !['long','short'].includes(signal.side) ||
        !['5m','15m'].includes(signal.interval) || !positive(signal.entry_price) ||
        !positive(signal.invalidation_price) || !positive(signal.target_price) ||
        !Number.isSafeInteger(signal.entry_at) || signal.entry_at<=0) {
      throw new TypeError('模拟开仓需要有效的已确认信号与入场证据。');
    }
    const conn=connection();
    conn.exec('BEGIN IMMEDIATE');
    try {
      const existing=conn.prepare('SELECT * FROM paper_positions WHERE signal_id=?').get(signal.id);
      if (existing) {
        conn.exec('COMMIT');
        return { allowed: true, inserted: false, position: decodePosition(existing) };
      }
      const priorDecision=conn.prepare("SELECT * FROM paper_events WHERE signal_id=? AND event_type='blocked' ORDER BY id DESC LIMIT 1").get(signal.id);
      if (priorDecision) {
        conn.exec('COMMIT');
        return { allowed: false, inserted: false, reasons: JSON.parse(priorDecision.payload_json).reasons??['该信号此前已被模拟风控拒绝。'] };
      }
      const account=accountRow(now());
      const openRisk=conn.prepare("SELECT COALESCE(SUM(risk_amount),0) AS n FROM paper_positions WHERE status IN ('open','review')").get().n;
      const openPositions=conn.prepare("SELECT COUNT(*) AS n FROM paper_positions WHERE status IN ('open','review')").get().n;
      const unrealizedTotal=conn.prepare("SELECT COALESCE(SUM(COALESCE(unrealized_pnl,0)),0) AS n FROM paper_positions WHERE status IN ('open','review')").get().n;
      const unrealizedPnlToday=conn.prepare("SELECT COALESCE(SUM(COALESCE(unrealized_pnl,0)-COALESCE(daily_mark_pnl,0)),0) AS n FROM paper_positions WHERE status IN ('open','review')").get().n;
      const risk=evaluatePaperRisk({
        equity:account.equity+unrealizedTotal,peakEquity:account.peak_equity,dailyStartEquity:account.daily_start_equity,
        realizedPnlToday:account.daily_realized_pnl,unrealizedPnlToday,openRiskUsd:openRisk,openPositions,
        side:signal.side,entryPrice:signal.entry_price,stopPrice:signal.invalidation_price,
      },JSON.parse(account.settings_json));
      if (!risk.allowed) {
        recordEvent(signal.id,'blocked',signal.entry_at,{reasons:risk.reasons,sizing:risk.sizing});
        conn.exec('COMMIT');
        return { allowed:false,inserted:true,reasons:risk.reasons,sizing:risk.sizing };
      }
      const slip=risk.settings.slippageBps/10_000;
      const entryPrice=signal.side==='long'?signal.entry_price*(1+slip):signal.entry_price*(1-slip);
      const quantity=risk.sizing.quantity;
      const entryFee=quantity*entryPrice*risk.settings.feeBps/10_000;
      const notionalUsd=quantity*entryPrice;
      const markExit=signal.side==='long'?signal.entry_price*(1-slip):signal.entry_price*(1+slip);
      const markExitFee=quantity*markExit*risk.settings.feeBps/10_000;
      const markGross=signal.side==='long'?(markExit-entryPrice)*quantity:(entryPrice-markExit)*quantity;
      const initialUnrealized=markGross-entryFee-markExitFee;
      const evidence=signal.evidence&&typeof signal.evidence==='object'?signal.evidence:{};
      conn.prepare(`INSERT INTO paper_positions
        (signal_id,symbol,interval,side,status,reference_entry_price,entry_price,stop_price,target_price,
         quantity,notional_usd,risk_amount,entry_fee,opened_at,reason,evidence_json,updated_at)
        VALUES(?,?,?,?, 'open',?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          signal.id,signal.symbol,signal.interval,signal.side,signal.entry_price,entryPrice,
          signal.invalidation_price,signal.target_price,quantity,notionalUsd,risk.sizing.totalRiskUsd,
          entryFee,signal.entry_at,'自动确认K线触价后的模拟入场；非真实成交。',JSON.stringify(evidence),now());
      conn.prepare('UPDATE paper_positions SET mark_price=?,mark_time=?,unrealized_pnl=? WHERE signal_id=?')
        .run(signal.entry_price,signal.entry_at,initialUnrealized,signal.id);
      const position=decodePosition(conn.prepare('SELECT * FROM paper_positions WHERE signal_id=?').get(signal.id));
      recordEvent(signal.id,'opened',signal.entry_at,{position,risk:risk.sizing,executionMode:'paper-only'});
      conn.exec('COMMIT');
      return {allowed:true,inserted:true,position,risk:risk.sizing};
    } catch(error) {
      conn.exec('ROLLBACK');
      throw error;
    }
  }

  function closeFromSignal(signalId,{price,at,result,reason='',evidence={}}={}) {
    if(typeof signalId!=='string'||!signalId||!positive(price)||!Number.isSafeInteger(at)||at<=0||
      !['won','lost','manual'].includes(result)) throw new TypeError('模拟平仓参数无效。');
    const conn=connection();
    conn.exec('BEGIN IMMEDIATE');
    try {
      const account=accountRow(now());
      const row=conn.prepare("SELECT * FROM paper_positions WHERE signal_id=? AND status IN ('open','review')").get(signalId);
      if(!row){conn.exec('COMMIT');return null;}
      if(at<row.opened_at)throw new TypeError('模拟平仓时间不能早于入场时间。');
      const settings=JSON.parse(account.settings_json);
      const slip=settings.slippageBps/10_000;
      const exitPrice=row.side==='long'?price*(1-slip):price*(1+slip);
      const exitFee=row.quantity*exitPrice*settings.feeBps/10_000;
      const gross=row.side==='long'?(exitPrice-row.entry_price)*row.quantity:(row.entry_price-exitPrice)*row.quantity;
      const realizedPnl=gross-row.entry_fee-exitFee;
      const equity=account.equity+realizedPnl;
      const dailyContribution=realizedPnl-(row.daily_mark_pnl??0);
      conn.prepare(`UPDATE paper_account SET equity=?,daily_realized_pnl=daily_realized_pnl+?,updated_at=? WHERE id=1`)
        .run(equity,dailyContribution,now());
      conn.prepare(`UPDATE paper_positions SET status='closed',signal_result=?,exit_price=?,exit_fee=?,realized_pnl=?,unrealized_pnl=0,
        closed_at=?,reason=?,evidence_json=?,updated_at=? WHERE signal_id=?`).run(
          result,exitPrice,exitFee,realizedPnl,at,String(reason),JSON.stringify(evidence??{}),now(),signalId);
      const remainingUnrealized=conn.prepare("SELECT COALESCE(SUM(unrealized_pnl),0) AS n FROM paper_positions WHERE status IN ('open','review')").get().n;
      const peak=Math.max(account.peak_equity,equity+remainingUnrealized);
      conn.prepare('UPDATE paper_account SET peak_equity=?,updated_at=? WHERE id=1').run(peak,now());
      const position=decodePosition(conn.prepare('SELECT * FROM paper_positions WHERE signal_id=?').get(signalId));
      recordEvent(signalId,'closed',at,{position,executionMode:'paper-only'});
      conn.exec('COMMIT');
      return position;
    } catch(error) {
      conn.exec('ROLLBACK');
      throw error;
    }
  }

  function markPrice(signalId,{price,at=now(),candleTime=at}={}) {
    if(typeof signalId!=='string'||!signalId||!positive(price)||!Number.isSafeInteger(at)||at<=0||
      !Number.isSafeInteger(candleTime)||candleTime<=0)throw new TypeError('模拟盯市参数无效。');
    const conn=connection();
    conn.exec('BEGIN IMMEDIATE');
    try {
      const row=conn.prepare("SELECT * FROM paper_positions WHERE signal_id=? AND status IN ('open','review')").get(signalId);
      if(!row){conn.exec('COMMIT');return null;}
      if(row.mark_time!==null&&row.mark_time!==undefined&&candleTime<=row.mark_time){
        conn.exec('COMMIT');
        return {updated:false,position:decodePosition(row)};
      }
      const account=accountRow(now());
      const settings=JSON.parse(account.settings_json);
      const slip=settings.slippageBps/10_000;
      const exitPrice=row.side==='long'?price*(1-slip):price*(1+slip);
      const exitFee=row.quantity*exitPrice*settings.feeBps/10_000;
      const gross=row.side==='long'?(exitPrice-row.entry_price)*row.quantity:(row.entry_price-exitPrice)*row.quantity;
      const unrealizedPnl=gross-row.entry_fee-exitFee;
      conn.prepare('UPDATE paper_positions SET mark_price=?,mark_time=?,unrealized_pnl=?,updated_at=? WHERE signal_id=?')
        .run(price,candleTime,unrealizedPnl,now(),signalId);
      const openUnrealized=conn.prepare("SELECT COALESCE(SUM(unrealized_pnl),0) AS n FROM paper_positions WHERE status IN ('open','review')").get().n;
      const equity=account.equity+openUnrealized;
      const peak=Math.max(account.peak_equity,equity);
      conn.prepare('UPDATE paper_account SET peak_equity=?,updated_at=? WHERE id=1').run(peak,now());
      recordEvent(signalId,'marked',at,{price,candleTime,unrealizedPnl,equity,executionMode:'paper-only'});
      const position=decodePosition(conn.prepare('SELECT * FROM paper_positions WHERE signal_id=?').get(signalId));
      conn.exec('COMMIT');
      return {updated:true,position,unrealizedPnl,equity};
    }catch(error){conn.exec('ROLLBACK');throw error;}
  }

  function markReview(signalId,{at=now(),reason='结果不明确，模拟仓位保留待复核。',evidence={}}={}) {
    const conn=connection();
    const row=conn.prepare("SELECT * FROM paper_positions WHERE signal_id=? AND status='open'").get(signalId);
    if(!row)return null;
    conn.prepare("UPDATE paper_positions SET status='review',reason=?,evidence_json=?,updated_at=? WHERE signal_id=? AND status='open'")
      .run(String(reason),JSON.stringify(evidence??{}),now(),signalId);
    recordEvent(signalId,'review',at,{reason,evidence});
    return decodePosition(conn.prepare('SELECT * FROM paper_positions WHERE signal_id=?').get(signalId));
  }

  function resolveReview(signalId,{price,at=now(),reason,confirmed}={}) {
    if(confirmed!==true)throw new TypeError('人工模拟平仓必须由用户明确确认。');
    if(typeof reason!=='string'||reason.trim().length<2||reason.length>500)
      throw new TypeError('人工模拟平仓需要填写有效原因。');
    const row=connection().prepare("SELECT * FROM paper_positions WHERE signal_id=? AND status='review'").get(signalId);
    if(!row)return null;
    return closeFromSignal(signalId,{
      price,at,result:'manual',reason:reason.trim(),
      evidence:{manualResolution:true,previousStatus:'review',markPrice:row.mark_price,markTime:row.mark_time},
    });
  }

  function summary(at=now()) {
    const account=accountRow(at);
    const conn=connection();
    const open=conn.prepare("SELECT * FROM paper_positions WHERE status IN ('open','review') ORDER BY opened_at DESC").all().map(decodePosition);
    const row=conn.prepare(`SELECT COUNT(*) AS trades,
      SUM(CASE WHEN status='closed' THEN 1 ELSE 0 END) AS closed,
      SUM(CASE WHEN status='closed' AND realized_pnl>0 THEN 1 ELSE 0 END) AS profitable,
      SUM(CASE WHEN status='closed' AND realized_pnl<=0 THEN 1 ELSE 0 END) AS unprofitable,
      COALESCE(SUM(CASE WHEN status='closed' THEN realized_pnl ELSE 0 END),0) AS realized
      FROM paper_positions`).get();
    const openRiskUsd=open.reduce((sum,p)=>sum+p.risk_amount,0);
    const unrealizedPnl=open.reduce((sum,p)=>sum+(p.unrealized_pnl??0),0);
    const equity=account.equity+unrealizedPnl;
    return {
      mode:'paper-only',currency:'USDT',
      initialEquity:account.initial_equity,realizedEquity:account.equity,unrealizedPnl,equity,peakEquity:account.peak_equity,
      dailyStartEquity:account.daily_start_equity,dailyRealizedPnl:account.daily_realized_pnl,dailyDate:account.daily_date,
      openRiskUsd,openPositions:open.length,
      dailyLossPct:Math.max(0,-(account.daily_realized_pnl+open.reduce((sum,p)=>sum+(p.unrealized_pnl??0)-(p.daily_mark_pnl??0),0)))/account.daily_start_equity*100,
      drawdownPct:Math.max(0,account.peak_equity-equity)/account.peak_equity*100,
      trades:row.trades??0,closed:row.closed??0,profitable:row.profitable??0,unprofitable:row.unprofitable??0,
      realizedPnl:row.realized??0,open,
      settings:JSON.parse(account.settings_json),
    };
  }

  function list({limit=100,status}={}) {
    if(!Number.isInteger(limit)||limit<1||limit>1000)throw new RangeError('模拟交易 limit 必须是 1 至 1000。');
    const rows=status
      ?connection().prepare('SELECT * FROM paper_positions WHERE status=? ORDER BY opened_at DESC LIMIT ?').all(status,limit)
      :connection().prepare('SELECT * FROM paper_positions ORDER BY opened_at DESC LIMIT ?').all(limit);
    return rows.map(decodePosition);
  }

  function events({limit=100}={}) {
    if(!Number.isInteger(limit)||limit<1||limit>2000)throw new RangeError('模拟事件 limit 必须是 1 至 2000。');
    return connection().prepare('SELECT * FROM paper_events ORDER BY id DESC LIMIT ?').all(limit)
      .map(row=>({...row,payload:JSON.parse(row.payload_json),payload_json:undefined}));
  }

  function backup({directory=join(dirname(filename),'backups')}={}) {
    if(filename===':memory:')return {skipped:true,reason:'in-memory test database'};
    mkdirSync(directory,{recursive:true,mode:0o700});
    const target=join(directory,`paper-trading-${now()}-${randomUUID().slice(0,8)}.sqlite`);
    const escaped=target.replaceAll("'","''");
    try {
      connection().exec(`VACUUM INTO '${escaped}'`);
      const {DatabaseSync}=require('node:sqlite');
      const snapshot=new DatabaseSync(target,{readOnly:true});
      let counts;
      try {
        snapshot.exec('PRAGMA query_only=ON;');
        const integrity=snapshot.prepare('PRAGMA integrity_check').get();
        if(integrity?.integrity_check!=='ok')throw new Error('模拟账户备份完整性检查失败。');
        counts={
          positions:snapshot.prepare('SELECT COUNT(*) AS n FROM paper_positions').get().n,
          events:snapshot.prepare('SELECT COUNT(*) AS n FROM paper_events').get().n,
        };
      } finally { snapshot.close(); }
      return {path:target,integrity:'ok',counts,sizeBytes:statSync(target).size,createdAt:now()};
    } catch(error) {
      try{unlinkSync(target);}catch{}
      throw error;
    }
  }

  return {
    openFromSignal,closeFromSignal,markPrice,markReview,resolveReview,summary,list,events,backup,
    close(){if(closed)return;closed=true;db?.close();db=undefined;},
  };
}
