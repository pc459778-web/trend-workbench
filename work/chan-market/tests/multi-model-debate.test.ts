import test from 'node:test';
import assert from 'node:assert/strict';
import { adjudicateDebate, validateChallenges, validateIndependentReports } from '../lib/multi-model-debate.ts';
import type { AdjudicationProposal, DebateHardGates, IndependentModelReport, ModelChallenge, ModelEvidence } from '../lib/multi-model-debate.ts';

const evidence: ModelEvidence[] = [
  { id: 'price', source: 'market-data', observedAt: 1_800_000_000_000, value: 'closed candle close above breakout level' },
  { id: 'flow', source: 'derivatives', observedAt: 1_800_000_000_000, value: 'taker buy imbalance positive' },
  { id: 'trend', source: 'indicator', observedAt: 1_800_000_000_000, value: '1h and 4h trend aligned' },
];
const reports: IndependentModelReport[] = [
  { modelId: 'model-a', role: 'trend', stage: 'independent', side: 'long', confidence: 0.8, thesis: 'Higher timeframe trend is up', evidenceIds: ['trend'], risks: ['late entry'] },
  { modelId: 'model-b', role: 'flow', stage: 'independent', side: 'long', confidence: 0.7, thesis: 'Taker flow supports continuation', evidenceIds: ['flow'], risks: ['flow may fade'] },
  { modelId: 'model-c', role: 'technical', stage: 'independent', side: 'long', confidence: 0.75, thesis: 'Closed breakout candle confirmed', evidenceIds: ['price'], risks: ['false breakout'] },
];
const challenges: ModelChallenge[] = [
  { modelId: 'model-b', targetModelId: 'model-a', stage: 'challenge', agrees: true, objection: 'Check whether entry is extended', counterEvidenceIds: ['price'] },
  { modelId: 'model-c', targetModelId: 'model-b', stage: 'challenge', agrees: false, objection: 'Flow may be a short-covering move', counterEvidenceIds: ['trend'] },
];
const proposal: AdjudicationProposal = {
  stage: 'adjudication', side: 'long', decision: 'ready', rationale: 'Independent evidence is aligned after challenge.',
  acceptedEvidenceIds: ['price', 'flow', 'trend'], unresolvedConflicts: [],
};
const gates: DebateHardGates = {
  dataFresh: true, dataComplete: true, closedCandleTrigger: true, priceInsideEntryZone: true,
  higherTimeframesAligned: true, energyConfirmed: true, riskRewardAtLeastMinimum: true, noInvalidation: true,
};

test('independent reports require distinct models and traceable evidence', () => {
  const result = validateIndependentReports([...reports, reports[0]], evidence);
  assert.equal(result.valid.length, 3);
  assert.equal(result.errors.length, 1);
});
test('challenge must target another known model and cite existing evidence', () => {
  const result = validateChallenges([
    ...challenges,
    { modelId: 'model-a', targetModelId: 'model-a', stage: 'challenge', agrees: false, objection: 'self challenge', counterEvidenceIds: ['missing'] },
  ], reports, evidence);
  assert.equal(result.valid.length, 2);
  assert.equal(result.errors.length, 1);
});
test('ready is allowed only after independent agreement and every hard gate passes', () => {
  const result = adjudicateDebate({ reports, challenges, proposal, gates, availableEvidence: evidence });
  assert.equal(result.consensus, 'aligned');
  assert.equal(result.validIndependentReports, 3);
  assert.equal(result.validChallenges, 2);
  assert.equal(result.approved, true);
  assert.equal(result.decision, 'ready');
});
test('model consensus cannot override missing closed-candle confirmation', () => {
  const result = adjudicateDebate({
    reports, challenges, proposal, gates: { ...gates, closedCandleTrigger: false }, availableEvidence: evidence,
  });
  assert.equal(result.approved, false);
  assert.equal(result.decision, 'waiting');
  assert.ok(result.blockedBy.includes('缺少已收盘K线触发确认'));
});
test('a central model cannot reverse unanimous independent direction without another debate', () => {
  const result = adjudicateDebate({
    reports, challenges, proposal: { ...proposal, side: 'short' }, gates, availableEvidence: evidence,
  });
  assert.equal(result.approved, false);
  assert.ok(result.blockedBy.includes('中央裁决方向与独立模型一致方向相反，需重新辩论。'));
});
test('mixed or insufficient model directions never become ready', () => {
  const mixed = adjudicateDebate({
    reports: [...reports.slice(0, 2), { ...reports[2], side: 'short' }],
    challenges, proposal, gates, availableEvidence: evidence,
  });
  assert.equal(mixed.consensus, 'mixed');
  assert.equal(mixed.approved, false);
  assert.equal(mixed.decision, 'waiting');
  const insufficient = adjudicateDebate({
    reports: reports.slice(0, 2), challenges, proposal, gates, availableEvidence: evidence,
  });
  assert.equal(insufficient.consensus, 'insufficient');
  assert.equal(insufficient.decision, 'observe');
});
test('an invalidated setup blocks model approval', () => {
  const result = adjudicateDebate({
    reports, challenges, proposal, gates: { ...gates, noInvalidation: false }, availableEvidence: evidence,
  });
  assert.equal(result.approved, false);
  assert.ok(result.blockedBy.includes('策略失效条件已触发'));
});
