import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createShortTermPaperLedger} from './short-term-paper-ledger.mjs';

function signal(id='paper:BTCUSDT:5m:1'){
  return {id,symbol:'BTCUSDT',interval:'5m',side:'long',entry_price:100,entry_at:1_000,
    invalidation_price:99,target_price:102.5,evidence:{method:'test-closed-candle'}};
}
function temporaryLedger(t){
  const dir=mkdtempSync(join(tmpdir(),'paper-ledger-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return createShortTermPaperLedger({filename:join(dir,'paper.sqlite'),now:()=>2_000});
}

test('opens an offline paper position idempotently from a confirmed signal',t=>{
  const ledger=temporaryLedger(t);
  const first=ledger.openFromSignal(signal());
  const second=ledger.openFromSignal(signal());
  assert.equal(first.allowed,true);
  assert.equal(first.inserted,true);
  assert.equal(second.inserted,false);
  assert.equal(first.position.status,'open');
  assert.ok(first.position.quantity>0);
  assert.ok(first.position.notional_usd<=10_000);
  assert.equal(ledger.summary().mode,'paper-only');
  assert.equal(ledger.summary().openPositions,1);
  assert.equal(ledger.events().filter(x=>x.event_type==='opened').length,1);
});

test('settles paper PnL with simulated fees and slippage, never as a live order',t=>{
  const ledger=temporaryLedger(t);
  const opened=ledger.openFromSignal(signal());
  const closed=ledger.closeFromSignal(signal().id,{price:102.5,at:2_000,result:'won',reason:'target',evidence:{source:'test'}});
  assert.equal(closed.status,'closed');
  assert.equal(closed.signal_result,'won');
  assert.ok(closed.realized_pnl>0);
  assert.ok(closed.entry_fee>0);
  assert.ok(closed.exit_fee>0);
  assert.ok(closed.exit_price<102.5);
  assert.ok(ledger.summary().equity>10_000);
  assert.equal(ledger.summary().openPositions,0);
  assert.equal(ledger.closeFromSignal(signal().id,{price:102.5,at:2_100,result:'won'}),null);
});

test('risk-blocked paper entries are audited and never create a position',t=>{
  const ledger=temporaryLedger(t);
  for(let i=0;i<3;i++){
    const item=signal(`paper:BTCUSDT:5m:${i}`);
    item.entry_at=1_000+i;
    assert.equal(ledger.openFromSignal(item).allowed,true);
  }
  const blocked=ledger.openFromSignal(signal('paper:BTCUSDT:5m:blocked'));
  assert.equal(blocked.allowed,false);
  assert.match(blocked.reasons.join(' '),/最大并发持仓数/);
  assert.equal(ledger.summary().openPositions,3);
  assert.equal(ledger.events().filter(x=>x.event_type==='blocked').length,1);
});

test('ambiguous paper positions remain in review and continue reserving risk',t=>{
  const ledger=temporaryLedger(t);
  ledger.openFromSignal(signal());
  const reviewed=ledger.markReview(signal().id,{at:2_000,reason:'candle gap',evidence:{source:'test'}});
  assert.equal(reviewed.status,'review');
  assert.equal(ledger.summary().openPositions,1);
  assert.ok(ledger.summary().openRiskUsd>0);
});

test('persists account equity and paper positions after reopening',t=>{
  const dir=mkdtempSync(join(tmpdir(),'paper-ledger-reopen-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const filename=join(dir,'paper.sqlite');
  const first=createShortTermPaperLedger({filename,now:()=>2_000});
  first.openFromSignal(signal());
  first.closeFromSignal(signal().id,{price:102.5,at:2_000,result:'won'});
  const equity=first.summary().equity;
  first.close();
  const second=createShortTermPaperLedger({filename,now:()=>3_000});
  assert.equal(second.summary().equity,equity);
  assert.equal(second.list()[0].status,'closed');
  second.close();
});

test('rejects malformed signals and keeps the simulation mode explicitly isolated',t=>{
  const ledger=temporaryLedger(t);
  assert.throws(()=>ledger.openFromSignal({...signal(),side:'neutral'}),/模拟开仓/);
  assert.equal(ledger.summary().mode,'paper-only');
});

test('creates an integrity-checked paper account backup without replacing the live database',t=>{
  const dir=mkdtempSync(join(tmpdir(),'paper-ledger-backup-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const filename=join(dir,'paper.sqlite');
  const ledger=createShortTermPaperLedger({filename,now:()=>2_000});
  ledger.openFromSignal(signal());
  const backup=ledger.backup();
  assert.equal(backup.integrity,'ok');
  assert.deepEqual(backup.counts,{positions:1,events:1});
  assert.ok(backup.sizeBytes>0);
  const restored=createShortTermPaperLedger({filename:backup.path,now:()=>3_000});
  assert.equal(restored.summary().openPositions,1);
  restored.close();
  assert.equal(ledger.summary().openPositions,1);
  ledger.close();
});

test('marks paper positions from closed candles and ignores stale marks',t=>{
  const ledger=temporaryLedger(t);
  const opened=ledger.openFromSignal(signal());
  const initial=ledger.summary();
  assert.ok(initial.unrealizedPnl<0);
  const marked=ledger.markPrice(signal().id,{price:98,at:2_000,candleTime:1_200});
  assert.equal(marked.updated,true);
  assert.equal(marked.position.mark_price,98);
  assert.ok(marked.unrealizedPnl<initial.unrealizedPnl);
  const after=ledger.summary();
  assert.ok(after.equity<initial.equity);
  assert.ok(after.dailyLossPct>0);
  const stale=ledger.markPrice(signal().id,{price:105,at:2_100,candleTime:1_100});
  assert.equal(stale.updated,false);
  assert.equal(ledger.summary().open[0].mark_price,98);
});

test('unrealized daily loss blocks additional paper entries',t=>{
  const ledger=temporaryLedger(t);
  ledger.openFromSignal(signal());
  ledger.markPrice(signal().id,{price:95,at:2_000,candleTime:1_200});
  const blocked=ledger.openFromSignal(signal('paper:ETHUSDT:5m:2'));
  assert.equal(blocked.allowed,false);
  assert.match(blocked.reasons.join(' '),/当日亏损上限/);
});

test('daily loss accounting resets to mark-to-market equity and avoids double-counting overnight PnL',t=>{
  const dir=mkdtempSync(join(tmpdir(),'paper-ledger-daily-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let clock=1_000;
  const ledger=createShortTermPaperLedger({filename:join(dir,'paper.sqlite'),now:()=>clock});
  ledger.openFromSignal(signal());
  ledger.markPrice(signal().id,{price:98,at:2_000,candleTime:1_200});
  const beforeRollover=ledger.summary();
  clock=86_401_000;
  const nextDay=ledger.summary();
  assert.ok(Math.abs(nextDay.dailyStartEquity-beforeRollover.equity)<1e-6);
  assert.equal(nextDay.dailyLossPct,0);
  ledger.markPrice(signal().id,{price:97,at:86_402_000,candleTime:86_401_500});
  const afterMark=ledger.summary();
  assert.ok(afterMark.dailyLossPct>0);
  const startOfDayMark=ledger.list()[0].daily_mark_pnl;
  const closed=ledger.closeFromSignal(signal().id,{price:96,at:86_403_000,result:'lost'});
  assert.ok(Math.abs(ledger.summary().dailyRealizedPnl-(closed.realized_pnl-startOfDayMark))<1e-6);
  ledger.close();
});
