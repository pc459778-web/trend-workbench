import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluatePaperRisk,DEFAULT_PAPER_RISK_SETTINGS} from './short-term-paper-risk.mjs';

const base=(overrides={})=>({
  equity:10_000,peakEquity:10_000,dailyStartEquity:10_000,
  realizedPnlToday:0,openRiskUsd:0,openPositions:0,
  side:'long',entryPrice:100,stopPrice:99,...overrides,
});

test('sizes paper positions from fixed account risk including round-trip fees and slippage',()=>{
  const result=evaluatePaperRisk(base());
  assert.equal(result.allowed,true);
  assert.equal(result.sizing.leverage,1);
  assert.equal(result.sizing.executionMode,'paper-only');
  assert.ok(result.sizing.quantity>0);
  assert.ok(result.sizing.totalRiskUsd<=result.sizing.riskBudgetUsd+1e-6);
  assert.ok(Math.abs(result.sizing.totalRiskUsd-50)<1e-6);
  assert.ok(result.sizing.notionalUsd<=result.sizing.maxNotionalUsd);
});

test('supports short-side stop geometry without changing risk sizing semantics',()=>{
  const result=evaluatePaperRisk(base({side:'short',entryPrice:100,stopPrice:101}));
  assert.equal(result.allowed,true);
  assert.equal(result.sizing.side,'short');
  assert.ok(result.sizing.totalRiskUsd<=result.sizing.riskBudgetUsd+1e-6);
});

test('caps notional at one-times equity when tight stops would oversize a paper position',()=>{
  const result=evaluatePaperRisk(base({stopPrice:99.999}));
  assert.equal(result.allowed,true);
  assert.ok(result.sizing.notionalUsd<=10_000);
  assert.ok(result.sizing.totalRiskUsd<result.sizing.riskBudgetUsd);
});

test('blocks positions that breach aggregate open risk or concurrent position limits',()=>{
  assert.equal(evaluatePaperRisk(base({openRiskUsd:200})).allowed,false);
  assert.match(evaluatePaperRisk(base({openRiskUsd:200})).reasons.join(' '),/总未平仓风险/);
  assert.match(evaluatePaperRisk(base({openPositions:3})).reasons.join(' '),/最大并发持仓数/);
});

test('blocks new paper positions at daily loss and account drawdown limits',()=>{
  assert.match(evaluatePaperRisk(base({realizedPnlToday:-200})).reasons.join(' '),/当日亏损上限/);
  assert.match(evaluatePaperRisk(base({equity:9_000,peakEquity:10_000})).reasons.join(' '),/最大回撤上限/);
});

test('rejects invalid stop geometry and unsafe risk settings',()=>{
  assert.throws(()=>evaluatePaperRisk(base({stopPrice:100})),/止损方向/);
  assert.throws(()=>evaluatePaperRisk(base(),{riskPerTradePct:0}),/riskPerTradePct/);
  assert.throws(()=>evaluatePaperRisk(base(),{maxConcurrentPositions:0}),/最大持仓数/);
  assert.equal(DEFAULT_PAPER_RISK_SETTINGS.riskPerTradePct,0.5);
});

test('includes unrealized paper losses in the daily loss stop',()=>{
  const result=evaluatePaperRisk(base({unrealizedPnlToday:-200}));
  assert.match(result.reasons.join(' '),/当日亏损上限/);
});
