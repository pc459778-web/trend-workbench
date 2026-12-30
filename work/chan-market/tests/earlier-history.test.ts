import assert from 'node:assert/strict';
import test from 'node:test';
import {AUTO_HISTORY_TARGET, createHistorySession, historySeriesKey, joinSnapshot} from '../lib/earlier-history.ts';
import {endAtTime} from '../lib/chart-viewport.ts';
import type {Candle, MarketData} from '../lib/market-types';

const bar = (time: number): Candle => ({time,open:10,high:12,low:9,close:11,volume:1,closed:true});
const identity = {market:'crypto',symbol:'BTCUSDT',interval:'1h',source:'example',adjustment:'unadjusted'} as const;
const feed: MarketData = {instrument:{id:'crypto:BTCUSDT',market:'crypto',symbol:'BTCUSDT',name:'Bitcoin',exchange:'example',currency:'USDT'},
  interval:'1h',source:identity.source,adjustment:identity.adjustment,asOf:'2026-01-01T00:00:00Z',availableIntervals:['1h'],warnings:[],delayNotice:'',candles:[10,11,12].map(bar)};
const page = (times: number[], status = 'more') => ({...identity, status, candles:times.map(bar)});
const times = (rows: Candle[]) => rows.map(row=>row.time);

test('history cursor is exclusive across pages and a nonempty last page is retained', async () => {
  const cursors:string[] = [];
  const replies = [page([8,9]),page([7],'end')];
  const session = createHistorySession(async url=>{
    const params = new URL(String(url),'http://localhost').searchParams;
    cursors.push(params.get('before')!);
    for (const [key,value] of Object.entries(identity)) assert.equal(params.get(key),value);
    return Response.json(replies.shift());
  });
  await session.load(feed);
  await session.load(feed);
  await session.load(feed);
  assert.deepEqual(cursors,['10','8']);
  assert.deepEqual(times(session.read().bars),[7,8,9,10,11,12]);
  assert.equal(session.read().status,'end');
});

test('a rolling refresh while a page is pending preserves the seam and the selected replay timestamp', async () => {
  let finish!: (response:Response)=>void;
  let calls=0;
  const session=createHistorySession(()=>{calls++;return new Promise(resolve=>{finish=resolve;});});
  const loading=session.load(feed);
  await session.load(feed);
  const fresh=[11,12,13].map(bar);
  session.refresh(fresh);
  finish(Response.json(page([8,9])));
  await loading;
  assert.equal(calls,1);
  assert.deepEqual(times(joinSnapshot(session.read().bars,fresh)),[8,9,10,11,12,13]);
  assert.equal(session.read().bars[endAtTime(session.read().bars,11)-1].time,11);
  const replacement=[bar(13),bar(14)];
  replacement[0].low=8;
  session.refresh(replacement);
  assert.deepEqual(session.read().bars,[]);
});

test('an old request cannot update a cancelled session or bridge unrelated price histories', async () => {
  let finish!: (response: Response)=>void;
  const session=createHistorySession(()=>new Promise(resolve=>{finish=resolve;}));
  const pending=session.load(feed);
  session.cancel();
  finish(Response.json(page([9])));
  await pending;
  assert.deepEqual(session.read(),{bars:[],status:'ready'});
  assert.deepEqual(times(joinSnapshot(feed.candles,[bar(30)])),[30]);
});

test('bad pages keep the previous bars intact and allow a retry', async () => {
  for (const invalid of [page([]),page([10]),page([8,8]),page([9,8]),page([9],'unsupported'),
    {...page([9]),symbol:'ETHUSDT'}, {...page([9]),source:'other'}, {...page([9]),adjustment:'adjusted'},
    {...page([]),candles:[{...bar(9),closed:false}]}, {...page([]),candles:[{...bar(9),low:0}]}]) {
    const replies=[page([9]), invalid, page([8])];
    const session=createHistorySession(async()=>Response.json(replies.shift()));
    await session.load(feed);
    const before=session.read().bars;
    await session.load(feed);
    assert.equal(session.read().status,'error');
    assert.equal(session.read().bars,before);
    await session.load(feed);
    assert.equal(session.read().status,'ready');
    assert.deepEqual(times(session.read().bars),[8,9,10,11,12]);
  }
});

function fill(start: number, count: number) {
  return Array.from({length:count}, (_, i) => bar(start + i));
}

test('opening a symbol fills the reference window serially, preserves the view and allows further manual history', async () => {
  const data = {...feed, candles:fill(9000, 801)};
  const limits: number[] = [], starts: number[] = [];
  let active = 0, maxActive = 0;
  const session = createHistorySession(async url => {
    const params = new URL(String(url), 'http://localhost').searchParams;
    const before = Number(params.get('before')), limit = Number(params.get('limit'));
    limits.push(limit);
    starts.push(before);
    maxActive = Math.max(maxActive, ++active);
    await Promise.resolve();
    active--;
    return Response.json({...identity,status:'more',candles:fill(before-limit, limit)});
  }, historySeriesKey(data));
  assert.equal(session.referencePending(data, data.candles.length), true);
  const loading = session.load(data, true);
  assert.equal(joinSnapshot(session.read().bars, data.candles), data.candles);
  await Promise.all([session.load(data), session.load(data, true), loading]);
  assert.equal(maxActive, 1);
  assert.deepEqual(limits, [500,500,500,500,399]);
  assert.deepEqual(starts, [9000,8500,8000,7500,7000]);
  assert.equal(session.read().bars.length, AUTO_HISTORY_TARGET);
  assert.equal(session.read().bars[endAtTime(session.read().bars, 9500)-1].time, 9500);
  assert.equal(session.referencePending(data, session.read().bars.length), false);
  await session.load(data, true);
  assert.equal(limits.length, 5);
  await session.load(data);
  assert.equal(session.read().bars.length, AUTO_HISTORY_TARGET + 500);
});

test('short archives stop, errors wait for manual retry, and the retry resumes the unfinished reference window', async () => {
  const replies = [Response.json(page([9])), new Response(null, {status:503}), Response.json(page([8])), Response.json(page([7], 'end'))];
  const session = createHistorySession(async () => replies.shift()!);
  await session.load(feed, true);
  assert.equal(session.read().status, 'error');
  assert.equal(session.referencePending(feed, session.read().bars.length), false);
  await session.load({...feed,candles:feed.candles.map(b=>({...b}))}, true);
  assert.equal(replies.length, 2);
  await session.load(feed);
  assert.equal(session.read().status, 'end');
  assert.equal(replies.length, 0);
  assert.deepEqual(times(session.read().bars), [7,8,9,10,11,12]);
});

test('a cancelled or superseded reference load cannot schedule its next page or overwrite its replacement', async () => {
  const pending: {signal:AbortSignal; finish:(r:Response)=>void}[] = [];
  const session = createHistorySession((_url, init) => new Promise(resolve => {
    pending.push({signal:init!.signal!, finish:resolve});
  }), historySeriesKey(feed));
  const original = session.load(feed, true);
  session.cancel();
  assert.equal(pending[0].signal.aborted, true);
  const next = session.load(feed, true);
  pending[0].finish(Response.json(page([8])));
  await original;
  assert.equal(session.read().status, 'loading');
  pending[1].finish(Response.json(page([9], 'end')));
  await next;
  assert.equal(session.read().status, 'end');
  assert.deepEqual(times(session.read().bars), [9,10,11,12]);
  await session.load({...feed, source:'different'}, true);
  assert.equal(pending.length, 2);
});

test('HSI final reports consume at most one automatic page, including across quote refreshes', async () => {
  const hsi = {...feed, instrument:{...feed.instrument,market:'hkf',id:'hkf:HSI',symbol:'HSI'}, interval:'1d'} as MarketData;
  let requests = 0;
  const session = createHistorySession(async () => Response.json({...page([9-requests++]),market:'hkf',symbol:'HSI',interval:'1d'}));
  await session.load(hsi, true);
  assert.equal(session.referencePending(hsi, session.read().bars.length), false);
  await session.load({...hsi, candles:fill(11,3)}, true);
  assert.equal(requests, 1);
  await session.load({...hsi, candles:fill(11,3)});
  assert.deepEqual(times(session.read().bars), [8,9,10,11,12,13]);
});

test('paging accepts signed epoch seconds including 1900 and the epoch itself', async () => {
  const first = Date.UTC(1900,0,1)/1000;
  const session = createHistorySession(async () => Response.json(page([first,-86400,0], 'end')));
  await session.load(feed, true);
  assert.deepEqual(times(session.read().bars), [first,-86400,0,10,11,12]);
});

test('an initial full snapshot makes no archive request and a new price basis can start a fresh reference window', async () => {
  let requests = 0;
  const session = createHistorySession(async () => { requests++; return Response.json(page([], 'end')); });
  const large = {...feed, candles:fill(10, AUTO_HISTORY_TARGET)};
  assert.equal(session.referencePending(large, large.candles.length), false);
  await session.load(large, true);
  assert.equal(requests, 0);
  await session.load(feed, true);
  assert.equal(requests, 1);
  const adjusted = {...feed, candles:feed.candles.map(b=>({...b, close:10.5}))};
  assert.equal(session.referencePending(adjusted, adjusted.candles.length), true);
  await session.load(adjusted, true);
  assert.equal(requests, 2);
  assert.equal(session.referencePending(adjusted, adjusted.candles.length), false);
});
