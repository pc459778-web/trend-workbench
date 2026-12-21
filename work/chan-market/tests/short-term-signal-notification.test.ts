import test from 'node:test';
import assert from 'node:assert/strict';
import {createShortTermSignalNotificationGate} from '../lib/short-term-signal-notification.ts';
import type {SignalCandidate} from '../lib/short-term-candidate-scan.ts';

const nowMs=1_800_000_300_000;
function candidate(id:string,overrides:Partial<SignalCandidate>={}):SignalCandidate {
  const side=overrides.side??'long';
  return {
    id,symbol:'BTCUSDT',interval:'5m',family:'momentum-burst',side,
    score:70,coveragePct:80,triggerPrice:100,invalidationPrice:98,targetPrice:103,
    riskReward:1.5,asOf:1_800_000_300,reasons:[],warnings:[],status:'watch',entryStatus:'waiting',
    ...overrides,
    marketRegime:overrides.marketRegime??{version:'wilder-adx14-v1',status:'ready',state:'trend',direction:side,adx:35,plusDI:30,minusDI:10,atrPct:1,volatilityPercentile:50,volatilitySamples:60,samples:80,asOf:1_800_000_300},
  };
}

test('startup snapshot establishes a baseline without notifying existing candidates',()=>{
  const gate=createShortTermSignalNotificationGate();
  assert.deepEqual(gate.observe('crypto:BTCUSDT:5m',[candidate('existing')],nowMs),[]);
  assert.deepEqual(gate.observe('crypto:BTCUSDT:5m',[candidate('existing')],nowMs),[]);
});

test('notifies only newly observed fresh watch candidates and deduplicates each id',()=>{
  const gate=createShortTermSignalNotificationGate();
  const existing=candidate('existing');
  gate.observe('crypto:BTCUSDT:5m',[existing],nowMs);
  const fresh=candidate('new',{entryStatus:'ready'});
  const filtered=candidate('filtered',{status:'filtered'});
  const stale=candidate('stale',{asOf:1_799_998_000,entryStatus:'ready'});
  assert.deepEqual(gate.observe('crypto:BTCUSDT:5m',[existing,fresh,filtered,stale],nowMs).map(item=>item.id),['new']);
  assert.deepEqual(gate.observe('crypto:BTCUSDT:5m',[existing,fresh],nowMs),[]);
});

test('notifies when an existing waiting candidate upgrades to ready',()=>{
  const gate=createShortTermSignalNotificationGate();
  const waiting=candidate('upgrade-me');
  gate.observe('crypto:BTCUSDT:5m',[waiting],nowMs);
  const ready={...waiting,entryStatus:'ready' as const};
  assert.deepEqual(gate.observe('crypto:BTCUSDT:5m',[ready],nowMs).map(item=>item.id),['upgrade-me']);
  assert.deepEqual(gate.observe('crypto:BTCUSDT:5m',[ready],nowMs),[]);
});

test('each symbol and timeframe establishes its own startup baseline',()=>{
  const gate=createShortTermSignalNotificationGate();
  const first=candidate('first');
  gate.observe('crypto:BTCUSDT:5m',[first],nowMs);
  assert.deepEqual(gate.observe('crypto:ETHUSDT:15m',[candidate('eth-existing',{symbol:'ETHUSDT',interval:'15m'})],nowMs),[]);
  assert.deepEqual(gate.observe('crypto:BTCUSDT:5m',[first,candidate('btc-new',{entryStatus:'ready'})],nowMs).map(item=>item.id),['btc-new']);
});

test('restarting monitoring resets startup baselines but keeps notification deduplication',()=>{
  const gate=createShortTermSignalNotificationGate();
  const first=candidate('first');
  gate.observe('crypto:BTCUSDT:5m',[first],nowMs);
  gate.resetBaselines();
  assert.deepEqual(gate.observe('crypto:BTCUSDT:5m',[first,candidate('arrived-during-restart')],nowMs),[]);
  assert.deepEqual(gate.observe('crypto:BTCUSDT:5m',[first,candidate('after-restart',{entryStatus:'ready'})],nowMs).map(item=>item.id),['after-restart']);
});
