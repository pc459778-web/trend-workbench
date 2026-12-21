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
  timeoutMs?: number;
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
class ProviderTimeoutError extends Error {
  constructor() {
    super('Provider call timed out.');
    this.name = 'TimeoutError';
  }
}

function createAbortError(): Error {
  const error = new Error('Operation was aborted.');
  error.name = 'AbortError';
  return error;
}

async function invokeWithTimeout<T>(
  invoke: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  parentSignal?: AbortSignal,
): Promise<T> {
  if (parentSignal?.aborted) throw createAbortError();

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onParentAbort: (() => void) | undefined;

  const aborted = new Promise<never>((_, reject) => {
    if (!parentSignal) return;
    onParentAbort = () => {
      controller.abort();
      reject(createAbortError());
    };
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  });

  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ProviderTimeoutError());
    }, timeoutMs);
  });

  try {
    const call = Promise.resolve().then(() => {
      if (parentSignal?.aborted) throw createAbortError();
      return invoke(controller.signal);
    });
    return await Promise.race([call, timeout, aborted]);
  } finally {
    if (timer) clearTimeout(timer);
    if (parentSignal && onParentAbort) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  }
}

export async function runIndependentRound(input: {
  snapshotId: string;
  evidence: ModelEvidence[];
  providers: ModelProviderAdapter[];
  budget: ModelCallBudget;
  signal?: AbortSignal;
}): Promise<IndependentRoundResult> {
  if (input.signal?.aborted) throw createAbortError();
  const { snapshotId, evidence, providers, budget } = input;
  {
    const minimumIndependentModels = budget.minimumIndependentModels ?? 3;
    const invalidBudget =
      !Number.isFinite(budget.maxEstimatedCostUsd) || budget.maxEstimatedCostUsd < 0 ||
      !Number.isInteger(budget.maxCalls) || budget.maxCalls < 0 ||
      !Number.isInteger(budget.maxConcurrent) || budget.maxConcurrent < 1 ||
      !Number.isFinite(budget.timeoutMs) || budget.timeoutMs < 1 ||
      !Number.isInteger(minimumIndependentModels) || minimumIndependentModels < 2;
    if (invalidBudget) {
      return { snapshotId, reports: [], logs: [], errors: ['Budget configuration is invalid.'], sufficient: false, estimatedCostUsd: 0 };
    }
  }
  const maxCalls = budget.maxCalls;
  const concurrency = budget.maxConcurrent;
  const timeoutMs = Math.max(1, Math.floor(budget.timeoutMs));
  const maxCost = budget.maxEstimatedCostUsd;
  const minimum = budget.minimumIndependentModels ?? 3;
  const logs: ModelCallLog[] = [];
  const reports: IndependentModelReport[] = [];
  const errors: string[] = [];
  const identities = new Set<string>();
  const eligible: ModelProviderAdapter[] = [];

  for (const provider of providers) {
    const identity = JSON.stringify([provider.providerId, provider.providerModelId, provider.modelVersion]);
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
      if (input.signal?.aborted) throw createAbortError();

      const provider = selected[cursor++];
      const started = Date.now();

      try {
        const providerTimeoutMs = Math.max(
          1,
          Math.floor(Math.min(timeoutMs, provider.timeoutMs ?? timeoutMs)),
        );

        const result = await invokeWithTimeout(
          signal => provider.invoke(
            { stage: 'independent', snapshotId, evidence },
            signal,
          ),
          providerTimeoutMs,
          input.signal,
        );

        const latencyMs = Date.now() - started;
        const report = result.report;
        const identityMatches =
          report.providerId === provider.providerId &&
          report.providerModelId === provider.providerModelId &&
          report.modelVersion === provider.modelVersion &&
          report.snapshotId === snapshotId &&
          report.stage === 'independent';

        if (!identityMatches) {
          logs.push({
            providerId: provider.providerId,
            providerModelId: provider.providerModelId,
            status: 'invalid',
            latencyMs,
            estimatedCostUsd: provider.estimatedCostUsdPerCall,
            actualCostUsd: result.actualCostUsd,
            error: 'Provider identity or snapshot mismatch.',
          });
          errors.push(
            `Invalid provider identity or snapshot from ${provider.providerId}/${provider.providerModelId}.`,
          );
        } else {
          reports.push(report);
          logs.push({
            providerId: provider.providerId,
            providerModelId: provider.providerModelId,
            status: 'success',
            latencyMs,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            estimatedCostUsd: provider.estimatedCostUsdPerCall,
            actualCostUsd: result.actualCostUsd,
          });
        }
      } catch (error) {
        if (input.signal?.aborted) throw createAbortError();

        const timedOut = error instanceof ProviderTimeoutError;
        const message = error instanceof Error
          ? error.message.slice(0, 180)
          : 'Provider call failed.';

        logs.push({
          providerId: provider.providerId,
          providerModelId: provider.providerModelId,
          status: timedOut ? 'timeout' : 'error',
          latencyMs: Date.now() - started,
          estimatedCostUsd: provider.estimatedCostUsdPerCall,
          error: timedOut ? 'Provider call timed out.' : message,
        });

        errors.push(
          `Provider call failed (${provider.providerId}/${provider.providerModelId}): ${timedOut ? 'Provider call timed out.' : message}`,
        );
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, selected.length) }, worker),
  );
  const checked = validateIndependentReports(reports, evidence);
  if (checked.errors.length) errors.push(...checked.errors);
  const validReports = checked.valid;
  const distinct = new Set(validReports.map(report => JSON.stringify([report.providerId, report.providerModelId, report.modelVersion])));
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
