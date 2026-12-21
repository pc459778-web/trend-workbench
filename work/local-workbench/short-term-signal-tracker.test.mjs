import test from 'node:test';
import assert from 'node:assert/strict';
import { trackPublishedSignals } from './short-term-signal-tracker.mjs';

function fixture(overrides = {}) {
  const signal = {
    id: 'BTCUSDT:5m:momentum-burst:301000:long',
    symbol: 'BTCUSDT',
    interval: '5m',
    side: 'long',
    family: 'momentum-burst',
    status: 'waiting_entry',
    generated_at: 300_000,
    entry_at: null,
    trigger_price: 100,
    invalidation_price: 95,
    target_price: 110,
    ...overrides,
  };
  const calls = [];
  const ledger = {
    list: () => [signal],
    confirmEntry(id, input) {
      calls.push({ action: 'entry', id, input });
      Object.assign(signal, { status: 'entered', entry_price: input.price, entry_at: input.at });
      return signal;
    },
    settle(id, input) {
      calls.push({ action: input.result, id, input });
      Object.assign(signal, { status: input.result, exit_price: input.price, settled_at: input.at });
      return signal;
    },
    markAmbiguous(id, input) {
      calls.push({ action: 'ambiguous', id, input });
      signal.status = 'ambiguous';
      return signal;
    },
    markUnentered(id, status, options) {
      calls.push({ action: status, id, options });
      signal.status = status;
      return signal;
    },
  };
  return { signal, ledger, calls };
}
const bar = (time, patch = {}) => ({
  time,
  open: 99,
  high: 103,
  low: 98,
  close: 102,
  closed: true,
  ...patch,
});

test('automatically enters and settles using successive closed candles with stored source evidence', async () => {
  const { signal, ledger, calls } = fixture();
  const result = await trackPublishedSignals({
    ledger,
    now: () => 1_000_000,
    getCandles: async () => ({
      source: 'verified-test-source',
      candles: [bar(300), bar(600, { open: 102, high: 111, low: 101, close: 109 })],
    }),
  });
  assert.equal(signal.status, 'won');
  assert.deepEqual(calls.map(call => call.action), ['entry', 'won']);
  assert.equal(calls[0].input.evidence.source, 'verified-test-source');
  assert.equal(calls[1].input.evidence.candleTime, 600);
  assert.equal(result.entered, 1);
  assert.equal(result.won, 1);
});

test('same entry candle touching a stop or target becomes ambiguous', async () => {
  const { signal, calls, ledger } = fixture();
  const result = await trackPublishedSignals({
    ledger,
    now: () => 1_000_000,
    getCandles: async () => ({ source: 'feed', candles: [bar(300, { low: 94 })] }),
  });
  assert.equal(signal.status, 'ambiguous');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, 'ambiguous');
  assert.equal(result.won, 0);
});

test('missing first candle marks a waiting signal as data_gap', async () => {
  const { signal, calls, ledger } = fixture();
  const result = await trackPublishedSignals({
    ledger,
    now: () => 1_000_000,
    getCandles: async () => ({ source: 'feed', candles: [bar(600)] }),
  });
  assert.equal(signal.status, 'data_gap');
  assert.equal(calls[0].action, 'data_gap');
  assert.equal(result.dataGap, 1);
});

test('expires an untriggered signal after twelve consecutive completed bars', async () => {
  const { signal, calls, ledger } = fixture();
  const candles = Array.from({ length: 12 }, (_, index) =>
    bar(300 + index * 300, { open: 99, high: 99.9, low: 98, close: 99.5 }),
  );
  const result = await trackPublishedSignals({
    ledger,
    now: () => 4_000_000,
    getCandles: async () => ({ source: 'feed', candles }),
  });
  assert.equal(signal.status, 'expired');
  assert.equal(calls.at(-1).action, 'expired');
  assert.equal(result.expired, 1);
});

test('a missing candle after entry becomes ambiguous rather than optimistic settlement', async () => {
  const { signal, calls, ledger } = fixture({
    status: 'entered',
    entry_at: 600_000,
    entry_price: 100,
  });
  const result = await trackPublishedSignals({
    ledger,
    now: () => 2_000_000,
    getCandles: async () => ({ source: 'feed', candles: [bar(900), bar(1500)] }),
  });
  assert.equal(signal.status, 'ambiguous');
  assert.equal(calls[0].action, 'ambiguous');
  assert.equal(result.won, 0);
});

test('paper portfolio opens and settles in sync with confirmed signal lifecycle', async () => {
  const { signal, ledger } = fixture();
  const paperCalls=[];
  const paperLedger={
    openFromSignal(record){paperCalls.push({action:'open',id:record.id,entry:record.entry_price});return {allowed:true,inserted:true};},
    closeFromSignal(id,input){paperCalls.push({action:'close',id,input});return {id,status:'closed'};},
    markPrice(id,input){paperCalls.push({action:'mark',id,input});return null;},
    markReview(id,input){paperCalls.push({action:'review',id,input});return null;},
  };
  const result=await trackPublishedSignals({
    ledger,paperLedger,now:()=>1_000_000,
    getCandles:async()=>({source:'verified-test-source',candles:[
      bar(300),bar(600,{open:102,high:111,low:101,close:109}),
    ]}),
  });
  assert.equal(signal.status,'won');
  assert.deepEqual(paperCalls.filter(call=>call.action!=='mark').map(call=>call.action),['open','close']);
  assert.equal(paperCalls[0].entry,100);
  assert.equal(paperCalls[1].input.result,'won');
  assert.equal(result.paperOpened,1);
  assert.equal(result.paperClosed,1);
});

test('paper risk rejection is audited without suppressing signal outcome tracking', async () => {
  const { signal, ledger }=fixture();
  const paperLedger={
    openFromSignal(){return {allowed:false,inserted:true,reasons:['paper risk cap']};},
    closeFromSignal(){return null;},
    markPrice(){return null;},
    markReview(){return null;},
  };
  const result=await trackPublishedSignals({
    ledger,paperLedger,now:()=>1_000_000,
    getCandles:async()=>({source:'verified-test-source',candles:[
      bar(300),bar(600,{open:102,high:111,low:101,close:109}),
    ]}),
  });
  assert.equal(signal.status,'won');
  assert.equal(result.won,1);
  assert.equal(result.paperBlocked,1);
  assert.equal(result.paperOpened,0);
});

test('reconciles a paper position after a signal settled before a process restart', async () => {
  const { signal, ledger }=fixture({
    status:'won',entry_price:100,entry_at:600_000,exit_price:110,settled_at:900_000,
    result_reason:'target reached',
  });
  const paperCalls=[];
  const paperLedger={
    openFromSignal(record){paperCalls.push({action:'open',record});return {allowed:true,inserted:true};},
    closeFromSignal(id,input){paperCalls.push({action:'close',id,input});return {id,status:'closed'};},
    markPrice(){return null;},
    markReview(){return null;},
  };
  const result=await trackPublishedSignals({
    ledger,paperLedger,now:()=>1_000_000,
    getCandles:async()=>{throw new Error('settled signal should not need another market fetch');},
  });
  assert.deepEqual(paperCalls.map(call=>call.action),['open','close']);
  assert.equal(paperCalls[1].input.price,110);
  assert.equal(result.paperOpened,1);
  assert.equal(result.paperClosed,1);
  assert.equal(result.checked,0);
});

test('marks an open paper position at the completion time of the latest closed candle',async()=>{
  const {signal,ledger}=fixture({status:'entered',entry_at:600_000,entry_price:100});
  const marks=[];
  const paperLedger={
    openFromSignal(){return {allowed:true,inserted:false};},
    closeFromSignal(){return null;},
    markReview(){return null;},
    markPrice(id,input){marks.push({id,input});return {updated:true};},
  };
  const result=await trackPublishedSignals({
    ledger,paperLedger,now:()=>2_000_000,
    getCandles:async()=>({source:'verified-test-source',candles:[bar(600),bar(900,{open:101,high:102,low:100.5,close:101.5})]}),
  });
  assert.equal(signal.status,'entered');
  assert.equal(marks.length,1);
  assert.equal(marks[0].input.price,101.5);
  assert.equal(marks[0].input.candleTime,1_200_000);
  assert.equal(result.paperMarked,1);
});
