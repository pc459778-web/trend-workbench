import test from 'node:test';
import assert from 'node:assert/strict';
import { runIndependentRound, type ModelProviderAdapter } from '../lib/multi-model-orchestrator.ts';
import type { IndependentModelReport, ModelEvidence } from '../lib/multi-model-debate.ts';

const evidence: ModelEvidence[] = [{ id: 'close-1', source: 'market-data', observedAt: 100, value: 'closed candle' }];
function adapter(id: string, options: { delay?: number; fail?: boolean; wrongSnapshot?: boolean; cost?: number } = {}): ModelProviderAdapter {
  return {
    providerId: 'provider-' + id, providerModelId: 'canonical-' + id, modelVersion: 'v1',
    estimatedCostUsdPerCall: options.cost ?? 0.01,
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
test('provider failure never manufactures a replacement report', async () => {
  const result = await runIndependentRound({ snapshotId: 'snap-1', evidence, providers: [adapter('a'), adapter('b', { fail: true }), adapter('c')], budget });
  assert.equal(result.sufficient, false);
  assert.equal(result.reports.length, 2);
  assert.ok(result.logs.some(log => log.status === 'error'));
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
test('provider timeout is recorded and never counted as a model report', async () => {
  const result = await runIndependentRound({ snapshotId: 'snap-1', evidence, providers: [adapter('a', { delay: 30 }), adapter('b'), adapter('c')], budget: { ...budget, timeoutMs: 5 } });
  assert.equal(result.sufficient, false);
  assert.ok(result.logs.some(log => log.status === 'timeout'));
});
