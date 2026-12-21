import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDebateHardGates } from '../lib/ai/debate-gates.ts';

const base = {
  asOf: 1_000_000, now: 1_001_000, interval: '5m' as const,
  closedCandleCount: 80, latestClosedCandleTime: 999_900,
  energy: { status:'ready', score:82, coveragePct:92, oiAligned:true },
  higherTimeframes: [
    {interval:'1h',direction:'up' as const,fresh:true},
    {interval:'4h',direction:'up' as const,fresh:true},
  ],
  candidate: {side:'long' as const,riskReward:2.1,status:'watch'},
  marketRegime: {status:'ready' as const,state:'trend' as const,direction:'long' as const},
  entry: {triggerConfirmed:true,currentPrice:100,zoneLow:99,zoneHigh:101},
};

test('all eight gates pass only with complete independent evidence',()=>{
  assert.deepEqual(buildDebateHardGates(base),{
    dataFresh:true,dataComplete:true,closedCandleTrigger:true,priceInsideEntryZone:true,
    higherTimeframesAligned:true,energyConfirmed:true,riskRewardAtLeastMinimum:true,noInvalidation:true,marketRegimeConfirmed:true,
  });
});

test('missing entry journal and unknown energy fail closed',()=>{
  const gates=buildDebateHardGates({...base,entry:null,energy:null});
  assert.equal(gates.closedCandleTrigger,false);
  assert.equal(gates.priceInsideEntryZone,false);
  assert.equal(gates.energyConfirmed,false);
});

test('stale data, conflicting higher timeframes and filtered candidate fail closed',()=>{
  const gates=buildDebateHardGates({...base,asOf:1,now:1_001_000,
    higherTimeframes:[{interval:'1h',direction:'up',fresh:true},{interval:'4h',direction:'down',fresh:true}],
    candidate:{side:'long',riskReward:2,status:'filtered'}});
  assert.equal(gates.dataFresh,false);
  assert.equal(gates.higherTimeframesAligned,false);
  assert.equal(gates.noInvalidation,false);
});

test('invalid price zone and insufficient risk reward fail closed',()=>{
  const gates=buildDebateHardGates({...base,
    entry:{triggerConfirmed:true,currentPrice:105,zoneLow:101,zoneHigh:99},
    candidate:{side:'long',riskReward:1.2,status:'watch'}});
  assert.equal(gates.priceInsideEntryZone,false);
  assert.equal(gates.riskRewardAtLeastMinimum,false);
});


test('range, volatile, insufficient and opposite-direction regimes block adjudication',()=>{
  for (const marketRegime of [
    {status:'ready' as const,state:'range' as const,direction:'neutral' as const},
    {status:'ready' as const,state:'volatile' as const,direction:'neutral' as const},
    {status:'insufficient' as const,state:'transition' as const,direction:'neutral' as const},
    {status:'ready' as const,state:'trend' as const,direction:'short' as const},
  ]) assert.equal(buildDebateHardGates({...base,marketRegime}).marketRegimeConfirmed,false);
  assert.equal(buildDebateHardGates(base).marketRegimeConfirmed,true);
});

test('closed-candle trigger no longer reads legacy forecast journal status',()=>{
  assert.equal(buildDebateHardGates({...base,entry:{triggerConfirmed:true,currentPrice:100,zoneLow:99,zoneHigh:101}}).closedCandleTrigger,true);
});
