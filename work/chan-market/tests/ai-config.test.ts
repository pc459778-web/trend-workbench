import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadModelAgents } from '../lib/ai/config.ts';

const localRows = [
  { id: 'trend-a', role: 'trend', endpoint: 'http://127.0.0.1:11434/v1/chat/completions', model: 'qwen2.5:3b' },
  { id: 'momentum-b', role: 'momentum', endpoint: 'http://localhost:11434/v1/chat/completions', model: 'llama3.2:3b' },
  { id: 'levels-c', role: 'levels', endpoint: 'http://[::1]:11434/v1/chat/completions', model: 'gemma2:2b', estimatedCostUsdPerCall: 0 },
];

test('local Ollama models need no API key and default to zero API cost', () => {
  const result = loadModelAgents(JSON.stringify(localRows), {});
  assert.equal(result.agents.length, 3);
  assert.equal(result.agents[0].apiKey, undefined);
  assert.equal(result.agents[0].isLocal, true);
  assert.equal(result.agents[0].estimatedCostUsdPerCall, 0);
  assert.equal(result.agents[2].estimatedCostUsdPerCall, 0);
  assert.equal(result.warnings.length, 0);
});

test('local-only mode rejects remote endpoints and remote mode is disabled', () => {
  const rows = [
    { id: 'remote', role: 'trend', endpoint: 'https://api.example/v1/chat/completions', model: 'm1', apiKeyEnv: 'TREND_TEST_KEY', estimatedCostUsdPerCall: 0.01 },
    { id: 'insecure', role: 'risk', endpoint: 'http://api.example/v1', model: 'm2' },
  ];
  const result = loadModelAgents(JSON.stringify(rows), { TREND_TEST_KEY: 'secret' });
  assert.equal(result.agents.length, 0);
  assert.equal(result.warnings.length, 2);
  assert.equal(JSON.stringify(result.warnings).includes('secret'), false);
  assert.equal(loadModelAgents(JSON.stringify(localRows), { TREND_AI_MODE: 'remote' }).agents.length, 0);
});

test('invalid JSON, invalid entries and duplicate IDs fail closed', () => {
  assert.equal(loadModelAgents('{').agents.length, 0);
  assert.equal(loadModelAgents('{"not":"an array"}').agents.length, 0);
  const rows = [
    { id: 'same', role: 'trend', endpoint: 'http://127.0.0.1:11434/v1/chat/completions', model: 'a' },
    { id: 'same', role: 'risk', endpoint: 'http://127.0.0.1:11434/v1/chat/completions', model: 'b' },
  ];
  const result = loadModelAgents(JSON.stringify(rows), {});
  assert.equal(result.agents.length, 1);
  assert.match(result.warnings[0], /invalid or duplicate/);
});

test('local mode ignores API key configuration and never loads secrets', () => {
  const rows = [{ id: 'a', role: 'trend', endpoint: 'http://127.0.0.1:11434/v1/chat/completions', model: 'a', apiKeyEnv: 'TREND_TEST_KEY' }];
  const result = loadModelAgents(JSON.stringify(rows), { TREND_TEST_KEY: 'secret' });
  assert.equal(result.agents.length, 1);
  assert.equal(result.agents[0].apiKey, undefined);
  assert.equal(JSON.stringify(result).includes('secret'), false);
});

test('invalid or negative local cost estimates are rejected; zero is valid', () => {
  const rows = [
    { id: 'zero', role: 'trend', endpoint: 'http://127.0.0.1:11434/v1/chat/completions', model: 'm1', estimatedCostUsdPerCall: 0 },
    { id: 'negative', role: 'risk', endpoint: 'http://127.0.0.1:11434/v1/chat/completions', model: 'm2', estimatedCostUsdPerCall: -1 },
  ];
  const result = loadModelAgents(JSON.stringify(rows), {});
  assert.equal(result.agents.length, 1);
  assert.equal(result.agents[0].estimatedCostUsdPerCall, 0);
  assert.match(result.warnings[0], /invalid cost estimate/);
});
