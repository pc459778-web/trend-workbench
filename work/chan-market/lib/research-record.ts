/**
 * Versioned, read-only research records.
 *
 * This module deliberately contains no AI client, network access, storage,
 * exchange credentials, or order-submission code. Callers must supply the
 * frozen market snapshot and its provenance.
 */

export const RESEARCH_RECORD_VERSION = 1 as const;

export type ResearchEvidenceKind =
  | "market_observation"
  | "derived_metric"
  | "chan_structure"
  | "external_context";

export interface ResearchEvidence {
  id: string;
  kind: ResearchEvidenceKind;
  statement: string;
  source: string;
  observedAt: string;
  candleTime?: string;
  /** A reference into the frozen snapshot or analysis payload. */
  snapshotRef?: string;
}

export interface ResearchHypothesis {
  statement: string;
  timeframe: string;
  /** Why the evidence supports this hypothesis; must not be a bare score. */
  rationale: string;
  confidence: "low" | "medium" | "high";
  confidenceRationale: string;
}

export interface ResearchInvalidation {
  condition: string;
  evidenceToWatch: string;
}

export interface ResearchMarketContext {
  instrument: string;
  interval: string;
  snapshotAsOf: string;
  source: string;
  /** Last candle timestamp permitted to influence this research record. */
  cutoffCandleTime: string;
  replay: boolean;
}

export interface ResearchRecord {
  schemaVersion: typeof RESEARCH_RECORD_VERSION;
  recordId: string;
  createdAt: string;
  context: ResearchMarketContext;
  hypothesis: ResearchHypothesis;
  evidence: ResearchEvidence[];
  invalidation: ResearchInvalidation[];
  unresolvedQuestions: string[];
  limitations: string[];
  /** Research only. This record cannot authorize or submit an order. */
  mode: "read_only_research";
}

export interface ResearchRecordValidation {
  valid: boolean;
  errors: string[];
}

const nonEmpty = (value: string | undefined): boolean =>
  typeof value === "string" && value.trim().length > 0;

/**
 * Validate a research record before it is displayed, exported, or persisted.
 * Timestamp fields must be parseable ISO-like date strings.
 */
export function validateResearchRecord(
  record: ResearchRecord,
): ResearchRecordValidation {
  const errors: string[] = [];
  const required: Array<[string, string | undefined]> = [
    ["recordId", record.recordId],
    ["createdAt", record.createdAt],
    ["instrument", record.context.instrument],
    ["interval", record.context.interval],
    ["snapshotAsOf", record.context.snapshotAsOf],
    ["source", record.context.source],
    ["cutoffCandleTime", record.context.cutoffCandleTime],
    ["hypothesis.statement", record.hypothesis.statement],
    ["hypothesis.timeframe", record.hypothesis.timeframe],
    ["hypothesis.rationale", record.hypothesis.rationale],
    ["hypothesis.confidenceRationale", record.hypothesis.confidenceRationale],
  ];

  for (const [field, value] of required) {
    if (!nonEmpty(value)) errors.push(`${field} is required`);
  }

  for (const [field, value] of [
    ["createdAt", record.createdAt],
    ["snapshotAsOf", record.context.snapshotAsOf],
    ["cutoffCandleTime", record.context.cutoffCandleTime],
  ] as const) {
    if (nonEmpty(value) && !Number.isFinite(Date.parse(value))) {
      errors.push(`${field} must be a valid timestamp`);
    }
  }

  if (record.mode !== "read_only_research") {
    errors.push("mode must be read_only_research");
  }
  if (record.evidence.length === 0) {
    errors.push("at least one evidence item is required");
  }
  if (record.invalidation.length === 0) {
    errors.push("at least one invalidation condition is required");
  }

  const cutoff = Date.parse(record.context.cutoffCandleTime);
  for (const item of record.evidence) {
    if (!nonEmpty(item.id)) errors.push("evidence id is required");
    if (!nonEmpty(item.statement)) errors.push("evidence statement is required");
    if (!nonEmpty(item.source)) errors.push("evidence source is required");
    if (!nonEmpty(item.observedAt) || !Number.isFinite(Date.parse(item.observedAt))) {
      errors.push(`evidence ${item.id || "(unknown)"} has an invalid observedAt`);
    }
    if (item.candleTime) {
      const candleTime = Date.parse(item.candleTime);
      if (!Number.isFinite(candleTime)) {
        errors.push(`evidence ${item.id || "(unknown)"} has an invalid candleTime`);
      } else if (Number.isFinite(cutoff) && candleTime > cutoff) {
        errors.push(`evidence ${item.id || "(unknown)"} is after the research cutoff`);
      }
    }
  }

  for (const item of record.invalidation) {
    if (!nonEmpty(item.condition)) errors.push("invalidation condition is required");
    if (!nonEmpty(item.evidenceToWatch)) errors.push("invalidation evidenceToWatch is required");
  }

  return { valid: errors.length === 0, errors };
}
