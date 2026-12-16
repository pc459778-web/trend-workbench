import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeConsensus, type ModelAgent, type MarketEvidence } from '../lib/ai/consensus.ts';

const evidence: MarketEvidence = {
  symbol: 'BTCUSDT',
  timeframe: '15m',
  asOf: 1_800_000_000_000,
  snapshot: { lastPrice: 90000, quoteVolume24h: 1_200_000_000 },
  technicalEvidence: ['15m structure higher highs', 'price near prior resistance'],
};
const agents: ModelAgent[] = [
  { id: 'trend', role: 'trend', endpoint: 'https://models.example/v1/chat/completions', model: 'model-a', apiKey: 'secret-a' },
  { id: 'momentum', role: 'momentum', endpoint: 'https://models.example/v1/chat/completions', model: 'model-b', apiKey: 'secret-b' },
  { id: 'risk', role: 'risk', endpoint: 'https://models.example/v1/chat/completions', model: 'model-c', apiKey: 'secret-c' },
];
function fakeFetch(directions: string[], confidence = 82): typeof fetch {
  let index = 0;
  return (async () => {
    const direction = directions[index++];
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ direction, confidence, reasons: ['evidence'], risks: [], invalidation: [] }) } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
}

test('three independent agreeing analysts can produce a gated direction', async () => {
  const result = await analyzeConsensus(evidence, agents, { fetcher: fakeFetch(['LONG', 'LONG', 'LONG']) });
  assert.equal(result.status, 'AGREED');
  assert.equal(result.direction, 'LONG');
  assert.equal(result.agreement, 100);
  assert.equal(result.opinions.length, 3);
});

test('a split panel is a conflict and cannot emit a trade direction', async () => {
  const result = await analyzeConsensus(evidence, agents, { fetcher: fakeFetch(['LONG', 'SHORT', 'LONG']) });
  assert.equal(result.status, 'CONFLICT');
  assert.equal(result.direction, 'NEUTRAL');
});

test('low confidence cannot pass the consensus gate', async () => {
  const result = await analyzeConsensus(evidence, agents, { minConfidence: 75, fetcher: fakeFetch(['SHORT', 'SHORT', 'SHORT'], 60) });
  assert.equal(result.status, 'CONFLICT');
  assert.equal(result.direction, 'NEUTRAL');
});

test('provider failures are isolated and insufficient analysts mean no signal', async () => {
  const result = await analyzeConsensus(evidence, agents, {
    fetcher: (async () => new Response('unavailable', { status: 503 })) as typeof fetch,
  });
  assert.equal(result.status, 'ERROR');
  assert.equal(result.direction, 'NEUTRAL');
  assert.equal(result.errors.length, 3);
});

test('non-HTTPS remote endpoints and credentials embedded in URLs are rejected', async () => {
  const insecure = [{ ...agents[0], endpoint: 'http://models.example/v1' }, ...agents.slice(1)];
  const result = await analyzeConsensus(evidence, insecure, { fetcher: fakeFetch(['LONG', 'LONG', 'LONG']) });
  assert.equal(result.status, 'INSUFFICIENT');
  assert.equal(result.direction, 'NEUTRAL');
  const embedded = [{ ...agents[0], endpoint: 'https://user:pass@models.example/v1' }, ...agents.slice(1)];
  const rejected = await analyzeConsensus(evidence, embedded, { fetcher: fakeFetch(['LONG', 'LONG', 'LONG']) });
  assert.equal(rejected.status, 'INSUFFICIENT');
});


test('neutral analysts count against directional agreement', async () => {
  const fiveAgents: ModelAgent[] = [
    ...agents,
    { id: 'levels', role: 'levels', endpoint: 'https://models.example/v1/chat/completions', model: 'model-d', apiKey: 'secret-d' },
    { id: 'challenger', role: 'challenger', endpoint: 'https://models.example/v1/chat/completions', model: 'model-e', apiKey: 'secret-e' },
  ];
  const result = await analyzeConsensus(evidence, fiveAgents, {
    fetcher: fakeFetch(['LONG', 'LONG', 'LONG', 'NEUTRAL', 'NEUTRAL']),
  });
  assert.equal(result.status, 'CONFLICT');
  assert.equal(result.direction, 'NEUTRAL');
  assert.equal(result.agreement, 60);
});
