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
  { providerId: 'provider-a', providerModelId: 'canonical-a', modelId: 'model-a', modelVersion: 'v1', snapshotId: 'snap-1', role: 'trend', stage: 'independent', side: 'long', confidence: 0.8, thesis: 'Higher timeframe trend is up', evidenceIds: ['trend'], risks: ['late entry'] },
  { providerId: 'provider-b', providerModelId: 'canonical-b', modelId: 'model-b', modelVersion: 'v2', snapshotId: 'snap-1', role: 'flow', stage: 'independent', side: 'long', confidence: 0.7, thesis: 'Taker flow supports continuation', evidenceIds: ['flow'], risks: ['flow may fade'] },
  { providerId: 'provider-c', providerModelId: 'canonical-c', modelId: 'model-c', modelVersion: 'v3', snapshotId: 'snap-1', role: 'technical', stage: 'independent', side: 'long', confidence: 0.75, thesis: 'Closed breakout candle confirmed', evidenceIds: ['price'], risks: ['false breakout'] },
];
const challenges: ModelChallenge[] = [
  { providerId: 'provider-a', providerModelId: 'canonical-a', modelId: 'model-a', snapshotId: 'snap-1', targetModelId: 'model-c', stage: 'challenge', agrees: true, objection: 'Check whether breakout confirmation is sufficient', counterEvidenceIds: ['flow'] },
  { providerId: 'provider-b', providerModelId: 'canonical-b', modelId: 'model-b', snapshotId: 'snap-1', targetModelId: 'model-a', stage: 'challenge', agrees: true, objection: 'Check whether entry is extended', counterEvidenceIds: ['price'] },
  { providerId: 'provider-c', providerModelId: 'canonical-c', modelId: 'model-c', snapshotId: 'snap-1', targetModelId: 'model-b', stage: 'challenge', agrees: false, objection: 'Flow may be a short-covering move', counterEvidenceIds: ['trend'] },
];
const proposal: AdjudicationProposal = {
  snapshotId: 'snap-1', stage: 'adjudication', side: 'long', decision: 'ready', rationale: 'Independent evidence is aligned after challenge.',
  acceptedEvidenceIds: ['price', 'flow', 'trend'], unresolvedConflicts: [],
};
const gates: DebateHardGates = {
  dataFresh: true, dataComplete: true, closedCandleTrigger: true, priceInsideEntryZone: true,
  higherTimeframesAligned: true, energyConfirmed: true, riskRewardAtLeastMinimum: true, noInvalidation: true, marketRegimeConfirmed: true,
};

test('independent reports require distinct models and traceable evidence', () => {
  const result = validateIndependentReports([...reports, reports[0]], evidence);
  assert.equal(result.valid.length, 3);
  assert.equal(result.errors.length, 1);
});
test('challenge must target another known model and cite existing evidence', () => {
  const result = validateChallenges([
    ...challenges,
    { providerId: 'provider-a', providerModelId: 'canonical-a', modelId: 'model-a', snapshotId: 'snap-1', targetModelId: 'model-a', stage: 'challenge', agrees: false, objection: 'self challenge', counterEvidenceIds: ['missing'] },
  ], reports, evidence);
  assert.equal(result.valid.length, 3);
  assert.equal(result.errors.length, 1);
});
test('every independent model must submit a valid challenge before approval', () => {
  const incomplete = adjudicateDebate({
    reports,
    challenges: challenges.filter(challenge => challenge.modelId !== 'model-a'),
    proposal,
    gates,
    availableEvidence: evidence,
  });

  assert.equal(incomplete.approved, false);
  assert.equal(incomplete.validIndependentReports, 3);
  assert.equal(incomplete.validChallenges, 2);
  assert.ok(incomplete.blockedBy.some(reason => reason.includes('交叉质疑不完整')));
});

test('ready is allowed only after independent agreement and every hard gate passes', () => {
  const result = adjudicateDebate({ reports, challenges, proposal, gates, availableEvidence: evidence });
  assert.equal(result.consensus, 'aligned');
  assert.equal(result.validIndependentReports, 3);
  assert.equal(result.validChallenges, 3);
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
test('a neutral independent report counts as disagreement, not a discarded vote', () => {
  const result = adjudicateDebate({
    reports: [...reports.slice(0, 2), { ...reports[2], side: 'neutral' }],
    challenges, proposal, gates, availableEvidence: evidence,
  });
  assert.equal(result.consensus, 'mixed');
  assert.equal(result.approved, false);
  assert.equal(result.decision, 'waiting');
});

test('an invalidated setup blocks model approval', () => {
  const result = adjudicateDebate({
    reports, challenges, proposal, gates: { ...gates, noInvalidation: false }, availableEvidence: evidence,
  });
  assert.equal(result.approved, false);
  assert.ok(result.blockedBy.includes('策略失效条件已触发'));
});

test('rejects aliased reports from the same provider model and mismatched snapshots', () => {
  const aliased = { ...reports[1], modelId: 'renamed-model' };
  const result = validateIndependentReports([...reports, aliased], evidence);
  assert.equal(result.valid.length, 3);
  assert.equal(result.errors.length, 1);
  const mismatched = validateIndependentReports([...reports, { ...reports[2], modelId: 'model-d', providerId: 'provider-d', snapshotId: 'snap-other' }], evidence);
  assert.equal(mismatched.valid.length, 3);
  assert.equal(mismatched.errors.length, 1);
});
test('colon-containing distinct report identities remain independent', () => {
  const result = validateIndependentReports([
    { ...reports[0], providerId: 'a:b', providerModelId: 'c', modelVersion: 'v1' },
    { ...reports[1], providerId: 'a', providerModelId: 'b:c', modelVersion: 'v1' },
    reports[2],
  ], evidence);

  assert.equal(result.valid.length, 3);
  assert.equal(result.errors.length, 0);
});

test('challenge ownership cannot be forged through colon identity collision', () => {
  const ownedReports = [
    { ...reports[0], providerId: 'a:b', providerModelId: 'c' },
    ...reports.slice(1),
  ];
  const forgedChallenge: ModelChallenge = {
    ...challenges[0],
    providerId: 'a',
    providerModelId: 'b:c',
    modelId: 'model-a',
    targetModelId: 'model-b',
  };

  const result = validateChallenges([forgedChallenge], ownedReports, evidence);
  assert.equal(result.valid.length, 0);
  assert.equal(result.errors.length, 1);
});

test('rejects challenges from a provider that does not own the model identity', () => {
  const result = validateChallenges([
    { ...challenges[0], providerId: 'forged-provider' },
  ], reports, evidence);
  assert.equal(result.valid.length, 0);
  assert.equal(result.errors.length, 1);
});
test('allows a challenge with no genuine counter-evidence', () => {
  const result = validateChallenges([
    { ...challenges[0], counterEvidenceIds: [] },
  ], reports, evidence);
  assert.equal(result.valid.length, 1);
  assert.equal(result.errors.length, 0);
});

test('rejects unknown and duplicate counter-evidence IDs', () => {
  const result = validateChallenges([
    { ...challenges[0], counterEvidenceIds: ['missing'] },
    { ...challenges[1], counterEvidenceIds: ['trend', 'trend'] },
  ], reports, evidence);
  assert.equal(result.valid.length, 0);
  assert.equal(result.errors.length, 2);
});

test('malformed adjudication arrays and hard gates fail closed without throwing', () => {
  const malformed = {
    ...proposal,
    acceptedEvidenceIds: undefined,
    unresolvedConflicts: undefined,
  } as unknown as AdjudicationProposal;
  const result = adjudicateDebate({
    reports, challenges, proposal: malformed,
    gates: { ...gates, energyConfirmed: undefined as unknown as boolean },
    availableEvidence: evidence,
  });
  assert.equal(result.approved, false);
  assert.ok(result.blockedBy.some(item => item.includes('证据列表格式无效')));
  assert.ok(result.blockedBy.some(item => item.includes('未解决冲突列表格式无效')));
  assert.ok(result.blockedBy.some(item => item.includes('硬门槛字段energyConfirmed')));
});

test('rejects adjudication based on a different market snapshot', () => {
  const result = adjudicateDebate({
    reports, challenges, proposal: { ...proposal, snapshotId: 'snap-other' }, gates, availableEvidence: evidence,
  });
  assert.equal(result.approved, false);
  assert.ok(result.blockedBy.includes('中央裁决与独立报告未使用同一冻结行情快照。'));
});
