import test from 'node:test';
import assert from 'node:assert/strict';
import {getAsianFutureCandles} from '../lib/asian-futures-data.ts';
import {asianFutureIntervals,normalizeAsianFuture,searchAsianFutures} from '../lib/asian-futures-catalog.ts';
import {asianFutureAvailableAt,asianFutureBarStart,asianFutureFourHourSlots,asianFutureSessionOpen,asianFutureTradeDate} from '../lib/asian-futures-time.ts';
import {parseHsiFinalReport} from '../lib/hkex-hsi-daily.ts';
import {asianFutureQuoteBounds} from '../lib/asian-futures-quote-time.ts';

const epoch=(local:string)=>Date.parse(local+'+08:00')/1000;
test('Asian futures have their own symbol namespace, currency, exchange, and available intervals',()=>{
  assert.equal(normalizeAsianFuture('cnf','rb'),'RB0');
  assert.equal(normalizeAsianFuture('hkf','^HSI'),null);
  assert.equal(normalizeAsianFuture('cnf','HSI'),null);
  assert.equal(searchAsianFutures('cnf','铁矿石')[0].exchange,'DCE');
  assert.equal(searchAsianFutures('hkf','Hang Seng')[0].currency,'HKD');
  assert.deepEqual(asianFutureIntervals('hkf'),['1d']);
});
test('China futures clock assigns Friday night and the early Saturday copper session to Monday',()=>{
  const late=epoch('2026-11-21T00:35:00'),friday=epoch('2026-11-20T21:15:00');
  assert.equal(asianFutureTradeDate('cnf','CU0',late),'2026-11-23');
  assert.equal(asianFutureSessionOpen('cnf','CU0',late),true);
  assert.equal(asianFutureSessionOpen('cnf','RB0',late),false);
  assert.equal(asianFutureSessionOpen('cnf','IF0',friday),false);
  assert.equal(asianFutureSessionOpen('cnf','CU0',epoch('2026-09-30T21:30:00')),false);
  assert.equal(asianFutureSessionOpen('cnf','RB0',epoch('2026-11-23T10:25:00')),false);
  assert.equal(asianFutureSessionOpen('cnf','IF0',epoch('2026-11-23T10:25:00')),true);
});
test('Shanghai gold, silver and crude use independent RMB listings and trade until 02:30',()=>{
  for(const [symbol,search,venue,unit] of [['AU0','Shanghai gold','SHFE','元/克'],['AG0','白银','SHFE','元/千克'],['SC0','上海原油','INE','元/桶']]){
    const instrument=searchAsianFutures('cnf',search)[0];
    assert.equal(instrument.id,'cnf:'+symbol);assert.equal(instrument.exchange,venue);
    assert.equal(instrument.currency,'CNY');assert.ok(instrument.name.includes(unit));
    const time=epoch('2026-11-21T02:29:59'),end=time+1;
    assert.equal(asianFutureTradeDate('cnf',symbol,time),'2026-11-23');
    assert.equal(asianFutureSessionOpen('cnf',symbol,time),true);
    assert.equal(asianFutureSessionOpen('cnf',symbol,end),false);
    assert.equal(asianFutureSessionOpen('cnf',symbol,epoch('2026-11-21T09:00:00')),false);
    assert.equal(asianFutureSessionOpen('cnf',symbol,epoch('2026-09-30T21:00:00')),false);
    const bounds={start:epoch('2026-11-21T02:00:00'),end:epoch('2026-11-23T09:30:00'),stamp:epoch('2026-11-23T09:30:00')};
    assert.deepEqual(asianFutureQuoteBounds('cnf',symbol,'1h',time),bounds);
    assert.deepEqual(asianFutureQuoteBounds('cnf',symbol,'1h',epoch('2026-11-23T09:04:00')),bounds);
    assert.equal(asianFutureBarStart('cnf',symbol,bounds.end,'1h'),bounds.start);
    assert.equal(asianFutureBarStart('cnf',symbol,end,'1m'),end-60);
    assert.ok(Number.isNaN(asianFutureBarStart('cnf',symbol,end,'1h')));
    assert.ok(Number.isNaN(asianFutureBarStart('cnf',symbol,epoch('2026-11-21T09:30:00'),'1h')));
  }
});
test('commodity and index hour bars use real traded minutes for their start and a conservative confirmation time',()=>{
  const end=epoch('2026-11-25T14:15:00');
  assert.equal(asianFutureBarStart('cnf','CU0',end,'1h'),epoch('2026-11-25T11:15:00'));
  assert.equal(asianFutureBarStart('cnf','CU0',epoch('2026-11-25T15:00:00'),'1h'),end);
  assert.equal(asianFutureBarStart('cnf','IF0',epoch('2026-11-25T14:00:00'),'1h'),epoch('2026-11-25T13:00:00'));
  assert.equal(asianFutureAvailableAt('cnf',end,'1h'),end+900);
  assert.equal(asianFutureBarStart('cnf','CU0',epoch('2026-11-23T00:00:00'),'1d'),epoch('2026-11-20T21:00:00'));
});
test('exchange report uses the first non-expired HSI month, after-hours open, traded extremes and daily settlement',()=>{
  const date='2026-11-24',report=[
    'HANG SENG INDEX FUTURES DAILY MARKET REPORT (Final)','HSI - Hang Seng Index Futures HK$50 per index point',
    'Prev. Trading Day of the Exchange        Trading Day of the Exchange','23 NOV 2026, MONDAY        24 NOV 2026, TUESDAY',
    'OCT-26   E    X | P   I  R   E | D   0  -234',
    'NOV-26  22,388 22,620 22,282 22,527 24,921 | 22,616 22,641 22,191 132,217 22,213 -158 | 25,957 22,000 157,138 89,481 -32,576',
  ].join('\n');
  assert.deepEqual(parseHsiFinalReport(report,date),{time:epoch(date+'T00:00:00'),open:22388,high:22641,low:22191,close:22213,volume:157138});
  assert.equal(parseHsiFinalReport(report,'2026-11-25'),null);
  assert.equal(parseHsiFinalReport(report.replace('(Final)','(Interim)'),date),null);
  assert.equal(parseHsiFinalReport(report.replace('157,138','157,137'),date),null);
  assert.equal(asianFutureAvailableAt('hkf',epoch(date+'T00:00:00'),'1d'),epoch('2026-11-25T08:00:00'));
});
test('RB four-hour buckets cross the weekend using exactly the scheduled traded quarter hours, and discard missing buckets',async()=>{
  const slots=asianFutureFourHourSlots('cnf','RB0','2026-11-23');
  assert.equal(slots.length,2);
  assert.deepEqual([slots[0].start,slots[0].end],[epoch('2026-11-20T21:00:00'),epoch('2026-11-23T11:15:00')]);
  assert.equal(asianFutureBarStart('cnf','RB0',slots[0].end,'4h'),slots[0].start);
  const rows=slots.flatMap(slot=>slot.children.map(time=>({d:new Date((time+28800)*1000).toISOString().slice(0,19).replace('T',' '),o:10,h:12,l:8,c:10,v:5})));
  const fetcher:typeof fetch=async url=>{assert.match(String(url),/type=15/);return Response.json(rows);};
  const read=()=>getAsianFutureCandles('cnf','RB0','4h',100,undefined,fetcher,epoch('2026-11-23T16:00:00')*1000);
  const all=await read();
  assert.deepEqual(all.candles.map(b=>b.volume),[80,35]);
  rows.splice(6,1);
  assert.deepEqual((await read()).candles.map(b=>b.time),[slots[1].end]);
});
test('native China daily chart and page validate OHLC, bound by cursor and return a consistent price basis',async()=>{
  const fetcher:typeof fetch=async url=>{
    assert.match(String(url),/InnerFuturesNewService.getDailyKLine\?symbol=IF0$/);
    return Response.json(['23','24','25','26'].map(d=>({d:'2026-11-'+d,o:'3900.0',h:'3910',l:'3890',c:'3905',v:'92000'})));
  };
  const now=epoch('2026-11-25T16:00:00')*1000;
  const initial=await getAsianFutureCandles('cnf','IF','1d',2,undefined,fetcher,now);
  assert.deepEqual(initial.candles.map(c=>c.time),[epoch('2026-11-24T00:00:00'),epoch('2026-11-25T00:00:00')]);
  const archive={before:initial.candles[0].time,source:initial.source,adjustment:initial.adjustment};
  const earlier=await getAsianFutureCandles('cnf','IF','1d',2,archive,fetcher,now);
  assert.equal(earlier.candles.length,1);
  assert.ok(earlier.candles[0].closed);
  await assert.rejects(getAsianFutureCandles('cnf','IF','1d',2,{...archive,source:'Cash index'},fetcher,now));
  await assert.rejects(getAsianFutureCandles('hkf','HSI','1h',2,undefined,fetcher,now));
});
