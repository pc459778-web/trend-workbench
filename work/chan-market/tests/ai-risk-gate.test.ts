import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRiskGate } from '../lib/ai/risk-gate.ts';

function candles(lastClose=100) {
  return Array.from({length:40},(_,i)=>({
    low:98+(i%3)*0.1,
    high:104+(i%4)*0.1,
    close:101+(i%3)*0.1,
  })).map((c,i)=>i===39?{low:lastClose-1,high:lastClose+1,close:lastClose}:c);
}

test('independent gate passes only when reference reward/risk is adequate',()=>{
  const result=evaluateRiskGate('LONG',candles(100));
  assert.equal(result.status,'PASS');
  assert.equal(result.direction,'LONG');
  assert.ok((result.riskReward??0)>=1.5);
});

test('independent gate vetoes poor reward/risk',()=>{
  const result=evaluateRiskGate('SHORT',candles(100));
  assert.equal(result.status,'BLOCKED');
  assert.equal(result.direction,'NEUTRAL');
});

test('neutral consensus is never converted into a directional view',()=>{
  const result=evaluateRiskGate('NEUTRAL',candles());
  assert.equal(result.status,'NOT_APPLICABLE');
  assert.equal(result.direction,'NEUTRAL');
});

test('insufficient or malformed candles fail closed',()=>{
  assert.equal(evaluateRiskGate('LONG',candles().slice(0,20)).status,'BLOCKED');
  const invalid=candles(); invalid[10]={low:110,high:100,close:105};
  assert.equal(evaluateRiskGate('LONG',invalid).status,'BLOCKED');
});
