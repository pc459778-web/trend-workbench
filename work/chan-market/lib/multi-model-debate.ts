/**
 * Multi-model adversarial review protocol.
 *
 * This module validates and safety-gates model outputs; it does not call an LLM,
 * manufacture market evidence, or execute trades. Provider adapters can be added
 * separately without changing the deterministic safety rules below.
 */
export type DebateSide = 'long' | 'short' | 'neutral';
export type DebateStage = 'independent' | 'challenge' | 'adjudication';
export type EntryDecision = 'observe' | 'waiting' | 'ready' | 'reject';

export interface ModelEvidence {
  id: string;
  source: 'market-data' | 'indicator' | 'structure' | 'derivatives' | 'replay';
  observedAt: number;
  value: string;
}
export interface IndependentModelReport {
  /** Provider/model identity is auditable; aliases cannot manufacture independence. */
  providerId: string;
  /** Canonical model identifier returned by the provider, not a UI alias. */
  providerModelId: string;
  modelId: string;
  modelVersion: string;
  snapshotId: string;
  role: 'trend' | 'technical' | 'flow' | 'risk' | 'general';
  stage: 'independent';
  side: DebateSide;
  confidence: number;
  thesis: string;
  evidenceIds: string[];
  risks: string[];
}
export interface ModelChallenge {
  providerId: string;
  providerModelId: string;
  modelId: string;
  snapshotId: string;
  targetModelId: string;
  stage: 'challenge';
  agrees: boolean;
  objection: string;
  counterEvidenceIds: string[];
}
export interface AdjudicationProposal {
  snapshotId: string;
  stage: 'adjudication';
  side: DebateSide;
  decision: EntryDecision;
  rationale: string;
  acceptedEvidenceIds: string[];
  unresolvedConflicts: string[];
}
export interface DebateHardGates {
  dataFresh: boolean;
  dataComplete: boolean;
  closedCandleTrigger: boolean;
  priceInsideEntryZone: boolean;
  higherTimeframesAligned: boolean;
  energyConfirmed: boolean;
  riskRewardAtLeastMinimum: boolean;
  noInvalidation: boolean;
}
export interface DebateResult {
  side: DebateSide;
  decision: EntryDecision;
  approved: boolean;
  blockedBy: string[];
  validIndependentReports: number;
  validChallenges: number;
  consensus: 'aligned' | 'mixed' | 'insufficient';
  rationale: string[];
}

const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const unique = (values: string[]) => new Set(values).size === values.length;

/** Reject malformed, duplicated, or evidence-free first-round model reports. */
export function validateIndependentReports(
  reports: IndependentModelReport[],
  availableEvidence: ModelEvidence[],
): { valid: IndependentModelReport[]; errors: string[] } {
  const errors: string[] = [];
  const evidenceIds = new Set(availableEvidence.map(item => item.id));
  const modelIds = new Set<string>();
  const providerModels = new Set<string>();
  let commonSnapshotId: string | null = null;
  const valid: IndependentModelReport[] = [];
  for (const report of reports) {
    const providerModel = [report.providerId, report.providerModelId, report.modelVersion].join(':');
    const invalid = !nonEmpty(report.providerId) || !nonEmpty(report.providerModelId) || !nonEmpty(report.modelId) || !nonEmpty(report.modelVersion)
      || !nonEmpty(report.snapshotId) || (commonSnapshotId !== null && report.snapshotId !== commonSnapshotId)
      || modelIds.has(report.modelId) || providerModels.has(providerModel)
      || report.stage !== 'independent'
      || !['trend', 'technical', 'flow', 'risk', 'general'].includes(report.role)
      || !['long', 'short', 'neutral'].includes(report.side)
      || !Number.isFinite(report.confidence) || report.confidence < 0 || report.confidence > 1
      || !nonEmpty(report.thesis) || !Array.isArray(report.evidenceIds)
      || !report.evidenceIds.length || !unique(report.evidenceIds)
      || report.evidenceIds.some(id => !evidenceIds.has(id))
      || !Array.isArray(report.risks);
    if (invalid) {
      errors.push(`模型报告无效或证据不可追溯：${report.modelId || 'unknown'}`);
      continue;
    }
    modelIds.add(report.modelId);
    providerModels.add(providerModel);
    commonSnapshotId ??= report.snapshotId;
    valid.push(report);
  }
  return { valid, errors };
}

/** A challenge is valid only when it targets another model and cites known evidence. */
export function validateChallenges(
  challenges: ModelChallenge[],
  reports: IndependentModelReport[],
  availableEvidence: ModelEvidence[],
): { valid: ModelChallenge[]; errors: string[] } {
  const errors: string[] = [];
  const modelIds = new Set(reports.map(item => item.modelId));
  const providerIds = new Map(reports.map(item => [item.modelId, [item.providerId, item.providerModelId].join(':')]));
  const snapshotIds = new Set(reports.map(item => item.snapshotId));
  const evidenceIds = new Set(availableEvidence.map(item => item.id));
  const valid: ModelChallenge[] = [];
  const challengePairs = new Set<string>();
  for (const challenge of challenges) {
    const invalid = !nonEmpty(challenge.providerId) || !nonEmpty(challenge.providerModelId)
      || !nonEmpty(challenge.modelId) || !modelIds.has(challenge.modelId)
      || providerIds.get(challenge.modelId) !== [challenge.providerId, challenge.providerModelId].join(':')
      || !nonEmpty(challenge.snapshotId) || !snapshotIds.has(challenge.snapshotId) || snapshotIds.size !== 1
      || !nonEmpty(challenge.targetModelId) || !modelIds.has(challenge.targetModelId)
      || challenge.modelId === challenge.targetModelId
      || challenge.stage !== 'challenge'
      || typeof challenge.agrees !== 'boolean'
      || !nonEmpty(challenge.objection)
      || !Array.isArray(challenge.counterEvidenceIds) || challenge.counterEvidenceIds.length === 0
      || !challenge.counterEvidenceIds.every(nonEmpty) || !unique(challenge.counterEvidenceIds)
      || challenge.counterEvidenceIds.some(id => !evidenceIds.has(id))
      || challengePairs.has(`${challenge.modelId}->${challenge.targetModelId}`);
    if (invalid) {
      errors.push(`模型质疑无效或缺少可追溯证据：${challenge.modelId || 'unknown'}`);
      continue;
    }
    challengePairs.add(`${challenge.modelId}->${challenge.targetModelId}`);
    valid.push(challenge);
  }
  return { valid, errors };
}

/**
 * The central model may propose a result, but cannot override deterministic
 * data/entry/risk gates. Model agreement is descriptive, never a substitute
 * for closed-candle trigger confirmation or a valid entry zone.
 */
export function adjudicateDebate(input: {
  reports: IndependentModelReport[];
  challenges: ModelChallenge[];
  proposal: AdjudicationProposal;
  gates: DebateHardGates;
  availableEvidence: ModelEvidence[];
  minimumIndependentModels?: number;
}): DebateResult {
  const checkedReports = validateIndependentReports(input.reports, input.availableEvidence);
  const checkedChallenges = validateChallenges(input.challenges, checkedReports.valid, input.availableEvidence);
  const minimum = Math.max(2, input.minimumIndependentModels ?? 3);
  // Neutral reports are valid evidence of uncertainty, not votes to discard.
  // A directional consensus requires every independent report to support the same side.
  const sides = new Set(checkedReports.valid.map(item => item.side));
  const consensus: DebateResult['consensus'] = checkedReports.valid.length < minimum
    ? 'insufficient' : sides.size === 1 && !sides.has('neutral') ? 'aligned' : 'mixed';
  const blockedBy = [
    ...checkedReports.errors,
    ...checkedChallenges.errors,
  ];
  if (checkedReports.valid.length < minimum) blockedBy.push(`独立模型不足：至少需要${minimum}个有效报告。`);
  if (consensus !== 'aligned') blockedBy.push('独立模型方向未形成一致结论。');
  if (input.proposal.stage !== 'adjudication') blockedBy.push('中央裁决阶段标记无效。');
  if (!['long', 'short', 'neutral'].includes(input.proposal.side)) blockedBy.push('中央裁决方向字段无效。');
  if (!['observe', 'waiting', 'ready', 'reject'].includes(input.proposal.decision)) blockedBy.push('中央裁决决策字段无效。');
  if (!Array.isArray(input.proposal.acceptedEvidenceIds)
    || !input.proposal.acceptedEvidenceIds.length
    || !input.proposal.acceptedEvidenceIds.every(nonEmpty)
    || !unique(input.proposal.acceptedEvidenceIds)) {
    blockedBy.push('中央裁决证据列表格式无效或存在重复。');
  }
  if (!Array.isArray(input.proposal.unresolvedConflicts)
    || !input.proposal.unresolvedConflicts.every(nonEmpty)) {
    blockedBy.push('中央裁决未解决冲突列表格式无效。');
  }
  const reportSnapshotIds = new Set(checkedReports.valid.map(item => item.snapshotId));
  if (!nonEmpty(input.proposal.snapshotId) || reportSnapshotIds.size !== 1 || !reportSnapshotIds.has(input.proposal.snapshotId)) {
    blockedBy.push('中央裁决与独立报告未使用同一冻结行情快照。');
  }
  if (!nonEmpty(input.proposal.rationale)) blockedBy.push('中央裁决缺少理由。');
  const requiredEvidence = new Set(input.availableEvidence.map(item => item.id));
  if (Array.isArray(input.proposal.acceptedEvidenceIds)
    && input.proposal.acceptedEvidenceIds.some(id => !requiredEvidence.has(id))) {
    blockedBy.push('中央裁决引用的证据无法追溯。');
  }
  const gateKeys: (keyof DebateHardGates)[] = [
    'dataFresh', 'dataComplete', 'closedCandleTrigger', 'priceInsideEntryZone',
    'higherTimeframesAligned', 'energyConfirmed', 'riskRewardAtLeastMinimum', 'noInvalidation',
  ];
  for (const key of gateKeys) {
    if (typeof input.gates?.[key] !== 'boolean') blockedBy.push(`硬门槛字段${key}缺失或格式无效。`);
  }
  const gateLabels: [keyof DebateHardGates, string][] = [
    ['dataFresh', '行情数据过期'],
    ['dataComplete', '行情数据不完整'],
    ['closedCandleTrigger', '缺少已收盘K线触发确认'],
    ['priceInsideEntryZone', '当前价格不在计划入场区间'],
    ['higherTimeframesAligned', '高周期方向未对齐'],
    ['energyConfirmed', '行情能量未确认'],
    ['riskRewardAtLeastMinimum', '风险回报未达到最低门槛'],
    ['noInvalidation', '策略失效条件已触发'],
  ];
  for (const [key, label] of gateLabels) if (!input.gates[key]) blockedBy.push(label);
  const side = input.proposal.side;
  if (side !== 'neutral' && sides.size === 1 && !sides.has(side)) blockedBy.push('中央裁决方向与独立模型一致方向相反，需重新辩论。');
  const approved = blockedBy.length === 0 && input.proposal.decision === 'ready' && side !== 'neutral';
  const decision: EntryDecision = approved ? 'ready'
    : input.proposal.decision === 'reject' ? 'reject'
    : checkedReports.valid.length < minimum ? 'observe' : 'waiting';
  return {
    side,
    decision,
    approved,
    blockedBy: [...new Set(blockedBy)],
    validIndependentReports: checkedReports.valid.length,
    validChallenges: checkedChallenges.valid.length,
    consensus,
    rationale: [input.proposal.rationale, ...(Array.isArray(input.proposal.unresolvedConflicts) ? input.proposal.unresolvedConflicts.filter(nonEmpty) : [])],
  };
}
