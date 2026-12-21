import test from 'node:test';
import assert from 'node:assert/strict';
import { runIndependentRound, type ModelProviderAdapter } from '../lib/multi-model-orchestrator.ts';
import type { IndependentModelReport, ModelEvidence } from '../lib/multi-model-debate.ts';

const evidence: ModelEvidence[] = [{ id: 'close-1', source: 'market-data', observedAt: 100, value: 'closed candle' }];
function adapter(id: string, options: { delay?: number; fail?: boolean; wrongSnapshot?: boolean; cost?: number; timeoutMs?: number } = {}): ModelProviderAdapter {
  return {
    providerId: 'provider-' + id, providerModelId: 'canonical-' + id, modelVersion: 'v1',
    estimatedCostUsdPerCall: options.cost ?? 0.01,
    timeoutMs: options.timeoutMs,
    async invoke(request, signal) {
      if (options.delay) await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, options.delay);
        signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')); }, { once: true });
      });
      if (options.fail) throw new Error('network failure');
      const report: IndependentModelReport = {
        providerId: 'provider-' + id, providerModelId: 'canonical-' + id, modelId: 'model-' + id,
        modelVersion: 'v1', snapshotId: options.wrongSnapshot ? 'other' : request.snapshotId,
        role: 'general', stage: 'independent', side: 'long', confidence: 0.7,
        thesis: 'Evidence supports an upward structure.', evidenceIds: ['close-1'], risks: [],
      };
      return { report, inputTokens: 100, outputTokens: 50 };
    },
  };
}
const budget = { maxCalls: 4, maxConcurrent: 2, timeoutMs: 100, maxEstimatedCostUsd: 1, minimumIndependentModels: 3 };

test('collects three distinct provider identities on one frozen snapshot', async () => {
  const result = await runIndependentRound({ snapshotId: 'snap-1', evidence, providers: [adapter('a'), adapter('b'), adapter('c')], budget });
  assert.equal(result.sufficient, true);
  assert.equal(result.reports.length, 3);
  assert.ok(result.reports.every(report => report.snapshotId === 'snap-1'));
  assert.equal(result.logs.filter(log => log.status === 'success').length, 3);
});
test('colon-containing distinct identities cannot collide', async () => {
  function customAdapter(id: string, providerId: string, providerModelId: string): ModelProviderAdapter {
    const base = adapter(id);
    return {
      ...base,
      providerId,
      providerModelId,
      modelVersion: 'v1',
      async invoke(request, signal) {
        const result = await base.invoke(request, signal);
        return {
          ...result,
          report: { ...result.report, providerId, providerModelId, modelVersion: 'v1' },
        };
      },
    };
  }

  const result = await runIndependentRound({
    snapshotId: 'snap-1',
    evidence,
    providers: [
      customAdapter('a', 'provider:a', 'b'),
      customAdapter('b', 'provider', 'a:b'),
    ],
    budget: { ...budget, minimumIndependentModels: 2 },
  });

  assert.equal(result.reports.length, 2);
  assert.equal(result.sufficient, true);
});

test('provider failure never manufactures a replacement report', async () => {
  const result = await runIndependentRound({ snapshotId: 'snap-1', evidence, providers: [adapter('a'), adapter('b', { fail: true }), adapter('c')], budget });
  assert.equal(result.sufficient, false);
  assert.equal(result.reports.length, 2);
  assert.ok(result.logs.some(log => log.status === 'error'));
  assert.ok(result.errors.some(error => error.includes('network failure')));
});
test('duplicate canonical model identities cannot count as independent', async () => {
  const alias = { ...adapter('a'), modelVersion: 'v1' };
  const result = await runIndependentRound({ snapshotId: 'snap-1', evidence, providers: [adapter('a'), alias, adapter('b'), adapter('c')], budget });
  assert.equal(result.reports.length, 3);
  assert.ok(result.errors.some(error => error.includes('Duplicate canonical model identity')));
});
test('rejects a provider response tied to another snapshot', async () => {
  const result = await runIndependentRound({ snapshotId: 'snap-1', evidence, providers: [adapter('a', { wrongSnapshot: true }), adapter('b'), adapter('c')], budget });
  assert.equal(result.sufficient, false);
  assert.equal(result.reports.length, 2);
  assert.ok(result.logs.some(log => log.status === 'invalid'));
});
test('enforces estimated cost and call-count budgets before invocation', async () => {
  const result = await runIndependentRound({
    snapshotId: 'snap-1', evidence, providers: [adapter('a', { cost: 0.6 }), adapter('b', { cost: 0.6 }), adapter('c', { cost: 0.1 })],
    budget: { ...budget, maxCalls: 2, maxEstimatedCostUsd: 0.7 },
  });
  assert.equal(result.reports.length, 2);
  assert.equal(result.estimatedCostUsd, 0.7);
  assert.ok(result.logs.some(log => log.status === 'budget-skipped'));
});
test('provider-specific timeout takes precedence when shorter than the stage budget', async () => {
  const result = await runIndependentRound({
    snapshotId: 'snap-1',
    evidence,
    providers: [adapter('a', { delay: 30, timeoutMs: 5 }), adapter('b'), adapter('c')],
    budget,
  });
  assert.equal(result.sufficient, false);
  assert.equal(result.reports.length, 2);
  assert.ok(result.logs.some(log => log.providerId === 'provider-a' && log.status === 'timeout'));
});

test('stage timeout remains the upper bound when provider timeout is longer', async () => {
  const result = await runIndependentRound({
    snapshotId: 'snap-1',
    evidence,
    providers: [adapter('a', { delay: 30, timeoutMs: 100 }), adapter('b'), adapter('c')],
    budget: { ...budget, timeoutMs: 5 },
  });
  assert.equal(result.sufficient, false);
  assert.equal(result.reports.length, 2);
  assert.ok(result.logs.some(log => log.providerId === 'provider-a' && log.status === 'timeout'));
});

test('provider timeout is recorded and never counted as a model report', async () => {
  const result = await runIndependentRound({ snapshotId: 'snap-1', evidence, providers: [adapter('a', { delay: 30 }), adapter('b'), adapter('c')], budget: { ...budget, timeoutMs: 5 } });
  assert.equal(result.sufficient, false);
  assert.ok(result.logs.some(log => log.status === 'timeout'));
});

test('external abort cancels an active provider call', async () => {
  const controller = new AbortController();
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => {
    markStarted = resolve;
  });
  let providerAborted = false;

  const first: ModelProviderAdapter = {
    ...adapter('a'),
    invoke(_request, signal) {
      markStarted();
      return new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => {
          providerAborted = true;
          reject(new Error('aborted'));
        }, { once: true });
      });
    },
  };

  const running = runIndependentRound({
    snapshotId: 'snap-1',
    evidence,
    providers: [first, adapter('b'), adapter('c')],
    budget: { ...budget, maxConcurrent: 1 },
    signal: controller.signal,
  });

  await started;
  controller.abort();

  await assert.rejects(
    running,
    (error: unknown) =>
      error instanceof Error && error.name === 'AbortError',
  );

  assert.equal(providerAborted, true);
});

test('external abort prevents queued providers from starting', async () => {
  const controller = new AbortController();
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => {
    markStarted = resolve;
  });
  let secondCalls = 0;

  const first: ModelProviderAdapter = {
    ...adapter('a'),
    invoke(_request, signal) {
      markStarted();
      return new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => {
          reject(new Error('aborted'));
        }, { once: true });
      });
    },
  };

  const second: ModelProviderAdapter = {
    ...adapter('b'),
    invoke() {
      secondCalls++;
      return Promise.reject(new Error('Should not start'));
    },
  };

  const running = runIndependentRound({
    snapshotId: 'snap-1',
    evidence,
    providers: [first, second, adapter('c')],
    budget: { ...budget, maxConcurrent: 1 },
    signal: controller.signal,
  });

  await started;
  controller.abort();

  await assert.rejects(
    running,
    (error: unknown) =>
      error instanceof Error && error.name === 'AbortError',
  );

  assert.equal(secondCalls, 0);
});

test('external abort settles even when provider ignores AbortSignal', async () => {
  const controller = new AbortController();
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => {
    markStarted = resolve;
  });

  const uncooperative: ModelProviderAdapter = {
    ...adapter('a'),
    invoke() {
      markStarted();
      return new Promise<never>(() => {});
    },
  };

  const running = runIndependentRound({
    snapshotId: 'snap-1',
    evidence,
    providers: [uncooperative, adapter('b'), adapter('c')],
    budget: { ...budget, maxConcurrent: 1 },
    signal: controller.signal,
  });

  await started;
  controller.abort();

  await assert.rejects(
    running,
    (error: unknown) =>
      error instanceof Error && error.name === 'AbortError',
  );
});




test('rejects invalid integer budget parameters without invoking providers', async () => {
  const invalidBudgets = [
    { ...budget, maxCalls: 1.5 },
    { ...budget, maxCalls: NaN },
    { ...budget, maxConcurrent: 1.5 },
    { ...budget, maxConcurrent: 0 },
    { ...budget, minimumIndependentModels: 1 },
    { ...budget, minimumIndependentModels: 2.5 },
    { ...budget, minimumIndependentModels: NaN },
  ];

  for (const invalid of invalidBudgets) {
    const result = await runIndependentRound({
      snapshotId: 'invalid-budget',
      evidence,
      providers: [],
      budget: invalid,
    });
    assert.equal(result.sufficient, false);
    assert.deepEqual(result.reports, []);
    assert.ok(result.errors.includes('Budget configuration is invalid.'));
  }
});
