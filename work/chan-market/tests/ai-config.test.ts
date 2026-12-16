import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadModelAgents } from '../lib/ai/config.ts';

test('model config resolves API keys by environment variable name', () => {
  const serialized = JSON.stringify([
    { id: 'trend-a', role: 'trend', endpoint: 'https://api.example/v1/chat/completions', model: 'm1', apiKeyEnv: 'TREND_TEST_KEY', weight: 1.5, estimatedCostUsdPerCall: 0.01 },
    { id: 'risk-b', role: 'risk', endpoint: 'https://api.example/v1/chat/completions', model: 'm2', apiKeyEnv: 'TREND_MISSING_KEY' },
  ]);
  const result = loadModelAgents(serialized, { TREND_TEST_KEY: 'test-secret' });
  assert.equal(result.agents.length, 1);
  assert.equal(result.agents[0].apiKey, 'test-secret');
  assert.equal(result.agents[0].weight, 1.5);
  assert.equal(result.warnings.length, 1);
  assert.equal(JSON.stringify(result.warnings).includes('test-secret'), false);
});

test('invalid JSON, invalid entries and duplicate IDs fail closed', () => {
  assert.equal(loadModelAgents('{').agents.length, 0);
  assert.equal(loadModelAgents('{"not":"an array"}').agents.length, 0);
  const rows = [
    { id: 'same', role: 'trend', endpoint: 'https://a.example', model: 'a', apiKeyEnv: 'TREND_A_KEY', estimatedCostUsdPerCall: 0.01 },
    { id: 'same', role: 'risk', endpoint: 'https://b.example', model: 'b', apiKeyEnv: 'TREND_B_KEY' },
  ];
  const result = loadModelAgents(JSON.stringify(rows), { TREND_A_KEY: 'a', TREND_B_KEY: 'b' });
  assert.equal(result.agents.length, 1);
  assert.match(result.warnings[0], /invalid or duplicate/);
});

test('API key values are never accepted as apiKeyEnv names', () => {
  const rows = [{ id: 'a', role: 'trend', endpoint: 'https://a.example', model: 'a', apiKeyEnv: 'sk-live-secret' }];
  const result = loadModelAgents(JSON.stringify(rows), {});
  assert.equal(result.agents.length, 0);
});


test('remote providers require HTTPS and endpoint URLs cannot contain credentials', () => {
  const rows = [
    { id: 'insecure', role: 'trend', endpoint: 'http://api.example/v1', model: 'm1', apiKeyEnv: 'TREND_A_KEY' },
    { id: 'embedded', role: 'risk', endpoint: 'https://user:pass@api.example/v1', model: 'm2', apiKeyEnv: 'TREND_B_KEY' },
    { id: 'local', role: 'levels', endpoint: 'http://127.0.0.1:1234/v1', model: 'm3', apiKeyEnv: 'TREND_C_KEY', estimatedCostUsdPerCall: 0.01 },
  ];
  const result = loadModelAgents(JSON.stringify(rows), { TREND_A_KEY: 'a', TREND_B_KEY: 'b', TREND_C_KEY: 'c' });
  assert.deepEqual(result.agents.map(agent => agent.id), ['local']);
  assert.equal(result.warnings.length, 2);
});


test('debate per-call cost estimates are accepted only as explicit positive numbers', () => {
  const rows = [
    { id: 'priced', role: 'trend', endpoint: 'https://a.example/v1', model: 'm1', apiKeyEnv: 'TREND_A_KEY', estimatedCostUsdPerCall: 0.02 },
    { id: 'unpriced', role: 'risk', endpoint: 'https://b.example/v1', model: 'm2', apiKeyEnv: 'TREND_B_KEY', estimatedCostUsdPerCall: -1 },
  ];
  const result = loadModelAgents(JSON.stringify(rows), { TREND_A_KEY: 'a', TREND_B_KEY: 'b' });
  assert.equal(result.agents[0].estimatedCostUsdPerCall, 0.02);
  assert.equal(result.agents[1].estimatedCostUsdPerCall, undefined);
});
