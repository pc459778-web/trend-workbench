import {
  validateIndependentReports,
  type IndependentModelReport,
  type ModelEvidence,
} from './multi-model-debate.ts';

export interface ModelProviderAdapter {
  providerId: string;
  /** Canonical provider model identifier, never a user-facing alias. */
  providerModelId: string;
  modelVersion: string;
  estimatedCostUsdPerCall: number;
  invoke(
    request: { stage: 'independent'; snapshotId: string; evidence: ModelEvidence[] },
    signal: AbortSignal,
  ): Promise<{ report: IndependentModelReport; inputTokens?: number; outputTokens?: number; actualCostUsd?: number }>;
}
export interface ModelCallBudget {
  maxCalls: number;
  maxConcurrent: number;
  timeoutMs: number;
  maxEstimatedCostUsd: number;
  minimumIndependentModels?: number;
}
export interface ModelCallLog {
  providerId: string;
  providerModelId: string;
  status: 'success' | 'error' | 'timeout' | 'budget-skipped' | 'invalid';
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  estimatedCostUsd: number;
  actualCostUsd?: number;
  error?: string;
}
export interface IndependentRoundResult {
  snapshotId: string;
  reports: IndependentModelReport[];
  logs: ModelCallLog[];
  errors: string[];
  sufficient: boolean;
  estimatedCostUsd: number;
}

/**
 * Provider-neutral first-round executor. It deliberately does not invent
 * reports when a provider fails and never treats aliases as independent models.
 * Secrets and network clients belong inside server-side adapters, not here.
 */
export async function runIndependentRound(input: {
  snapshotId: string;
  evidence: ModelEvidence[];
  providers: ModelProviderAdapter[];
  budget: ModelCallBudget;
}): Promise<IndependentRoundResult> {
  const { snapshotId, evidence, providers, budget } = input;
  const maxCalls = Math.max(0, Math.floor(budget.maxCalls));
  const concurrency = Math.max(1, Math.floor(budget.maxConcurrent));
  const timeoutMs = Math.max(1, Math.floor(budget.timeoutMs));
  const maxCost = Math.max(0, budget.maxEstimatedCostUsd);
  const minimum = Math.max(2, Math.floor(budget.minimumIndependentModels ?? 3));
  const logs: ModelCallLog[] = [];
  const reports: IndependentModelReport[] = [];
  const errors: string[] = [];
  const identities = new Set<string>();
  const eligible: ModelProviderAdapter[] = [];

  for (const provider of providers) {
    const identity = [provider.providerId, provider.providerModelId, provider.modelVersion].join(':');
    if (!provider.providerId.trim() || !provider.providerModelId.trim() || !provider.modelVersion.trim()
      || !Number.isFinite(provider.estimatedCostUsdPerCall) || provider.estimatedCostUsdPerCall < 0) {
      errors.push('Provider configuration is incomplete or has an invalid cost estimate.');
      continue;
    }
    if (identities.has(identity)) {
      errors.push(`Duplicate canonical model identity skipped: ${provider.providerId}/${provider.providerModelId}.`);
      continue;
    }
    identities.add(identity);
    eligible.push(provider);
  }

  const selected: ModelProviderAdapter[] = [];
  let reservedCost = 0;
  for (const provider of eligible) {
    if (selected.length >= maxCalls) {
      logs.push({ providerId: provider.providerId, providerModelId: provider.providerModelId, status: 'budget-skipped', latencyMs: 0, estimatedCostUsd: 0 });
      continue;
    }
    if (reservedCost + provider.estimatedCostUsdPerCall > maxCost + 1e-12) {
      logs.push({ providerId: provider.providerId, providerModelId: provider.providerModelId, status: 'budget-skipped', latencyMs: 0, estimatedCostUsd: 0 });
      continue;
    }
    selected.push(provider);
    reservedCost += provider.estimatedCostUsdPerCall;
  }

  let cursor = 0;
  const worker = async () => {
    while (cursor < selected.length) {
      const provider = selected[cursor++];
      const started = Date.now();
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error('Provider call timed out.'));
          }, timeoutMs);
        });
        const result = await Promise.race([
          provider.invoke({ stage: 'independent', snapshotId, evidence }, controller.signal),
          timeout,
        ]);
        const latencyMs = Date.now() - started;
        const report = result.report;
        const identityMatches = report.providerId === provider.providerId
          && report.providerModelId === provider.providerModelId
          && report.modelVersion === provider.modelVersion
          && report.snapshotId === snapshotId
          && report.stage === 'independent';
        if (!identityMatches) {
          logs.push({ providerId: provider.providerId, providerModelId: provider.providerModelId, status: 'invalid', latencyMs, estimatedCostUsd: provider.estimatedCostUsdPerCall, actualCostUsd: result.actualCostUsd, error: 'Provider identity or snapshot mismatch.' });
          errors.push(`Invalid provider identity or snapshot from ${provider.providerId}/${provider.providerModelId}.`);
        } else {
          reports.push(report);
          logs.push({ providerId: provider.providerId, providerModelId: provider.providerModelId, status: 'success', latencyMs, inputTokens: result.inputTokens, outputTokens: result.outputTokens, estimatedCostUsd: provider.estimatedCostUsdPerCall, actualCostUsd: result.actualCostUsd });
        }
      } catch (error) {
        const timedOut = controller.signal.aborted;
        const message = error instanceof Error ? error.message.slice(0, 180) : 'Provider call failed.';
        logs.push({ providerId: provider.providerId, providerModelId: provider.providerModelId, status: timedOut ? 'timeout' : 'error', latencyMs: Date.now() - started, estimatedCostUsd: provider.estimatedCostUsdPerCall, error: timedOut ? 'Provider call timed out.' : message });
        errors.push(`Provider call failed: ${provider.providerId}/${provider.providerModelId}.`);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, selected.length) }, worker));

  const checked = validateIndependentReports(reports, evidence);
  if (checked.errors.length) errors.push(...checked.errors);
  const validReports = checked.valid;
  const distinct = new Set(validReports.map(report => [report.providerId, report.providerModelId, report.modelVersion].join(':')));
  const estimatedCostUsd = logs.reduce((sum, log) => sum + log.estimatedCostUsd, 0);
  return {
    snapshotId,
    reports: validReports,
    logs,
    errors,
    sufficient: distinct.size >= minimum,
    estimatedCostUsd,
  };
}
