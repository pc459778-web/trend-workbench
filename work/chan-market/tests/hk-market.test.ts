import assert from 'node:assert/strict';
import {test} from 'node:test';
import {getCandles,getOlderHistory,normalizeSymbol,searchInstruments} from '../lib/market-data.ts';
import {hkPeriodStart,hkRows} from '../lib/hk-candles.ts';
import {hongKongSymbol,searchHongKong} from '../lib/hk-catalog.ts';

const time=(clock:string)=>Date.parse('2025-11-24T'+clock+':00+08:00')/1000;
const bar=(clock:string,volume=100)=>({time:time(clock),open:10,high:12,low:8,close:11,volume});
const halfHours=['09:30','10:00','10:30','11:00','11:30','13:00','13:30','14:00','14:30','15:00','15:30'];

test('Hong Kong stock identifiers preserve counter codes and accept names and aliases',async()=>{
  for(const value of ['700','0700','00700','0700.hk','HK00700'])
    assert.equal(normalizeSymbol('hk',value),'00700.HK');
  assert.equal(normalizeSymbol('hk','80700'),'80700.HK');
  for(const value of ['00000','600700','700.SH','HK700.HK','0700/USD'])assert.equal(hongKongSymbol(value),null);
  for(const query of ['腾讯','騰訊','Tencent','tengxun','txkg'])assert.equal(searchHongKong(query)[0]?.symbol,'00700.HK');
  assert.equal((await searchInstruments('hk','0700.HK')).results[0].currency,'HKD');
  assert.deepEqual((await searchInstruments('hk','600700.SH')).results,[]);
});

test('HK candle validation discards lunch, appended quotes and rows with missing volume',()=>{
  const input=[bar('16:00'),bar('12:00'),bar('13:00'),bar('12:30'),bar('11:30'),bar('13:30',NaN)];
  assert.deepEqual(hkRows(input,'30m','Yahoo',time('17:00')).map(c=>c.time),[time('11:30'),time('13:00')]);
  assert.deepEqual(hkRows([bar('13:00')],'30m','Yahoo',time('13:05'),true),[]);
  const weekly=hkPeriodStart('2025-11-28','1w');
  const monthly=hkPeriodStart('2025-11-28','1M');
  assert.equal(new Date(weekly*1000).toISOString(),'2025-11-23T16:00:00.000Z');
  assert.equal(new Date(monthly*1000).toISOString(),'2025-10-31T16:00:00.000Z');
  assert.deepEqual(hkRows([{...bar('09:30'),time:weekly},bar('15:30')],'1w','Yahoo',time('17:00')).map(c=>c.time),[weekly]);
});

test('hour and four-hour HK charts use 30-minute observations and retain actual volume',async t=>{
  const calls:string[]=[];
  t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{
    const url=new URL(String(input));
    if(!url.hostname.includes('yahoo'))return new Response('',{status:503});
    calls.push(url.pathname+'?'+url.searchParams.get('interval'));
    const rows=halfHours.map(clock=>bar(clock));
    return Response.json({chart:{result:[{meta:{symbol:'0941.HK',exchangeName:'HKG',exchangeTimezoneName:'Asia/Hong_Kong',dataGranularity:'30m',currency:'HKD'},
      timestamp:rows.map(row=>row.time),indicators:{quote:[{open:rows.map(row=>row.open),high:rows.map(row=>row.high),low:rows.map(row=>row.low),close:rows.map(row=>row.close),volume:rows.map(row=>row.volume)}]}}]}});
  });
  const hourly=await getCandles('hk','941','1h',105);
  assert.deepEqual(hourly.candles.map(x=>x.time),['09:30','10:30','11:30','13:00','14:00','15:00'].map(time));
  assert.deepEqual(hourly.candles.map(x=>x.volume),[200,200,100,200,200,200]);
  const four=await getCandles('hk','941','4h',105);
  assert.deepEqual(four.candles.map(x=>x.time),['09:30','14:30'].map(time));
  assert.deepEqual(four.candles.map(x=>x.volume),[800,300]);
  assert.ok(four.candles.every(x=>x.closed));
  assert.deepEqual(calls,['/v8/finance/chart/0941.HK?30m','/v8/finance/chart/0941.HK?30m']);
});

test('HK history pins its original source, normalizes end labels, volume and cursor',async t=>{
  const calls:string[]=[];
  t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{
    const url=new URL(String(input));
    calls.push(url.hostname);
    assert.equal(url.searchParams.get('secid'),'116.00700');
    assert.equal(url.searchParams.get('fqt'),'0');
    return Response.json({data:{code:'00700',market:116,klines:[
      '2025-11-24 10:00,10,11,12,8,2300','2025-11-24 10:30,11,12,13,9,1200',
      '2025-11-24 11:00,12,13,14,10,500',
    ]}});
  });
  const params=new URLSearchParams({market:'hk',symbol:'700',interval:'30m',limit:'5',before:String(time('10:30')),
    source:'东方财富 港股行情 · push2his.eastmoney.com',adjustment:'不复权（原始价格）；成交量单位：股'});
  const page=await getOlderHistory(params);
  assert.equal(page.status,'more');
  assert.deepEqual(page.candles.map(x=>[x.time,x.volume]),[[time('09:30'),2300],[time('10:00'),1200]]);
  params.set('source','yahoo');
  assert.equal((await getOlderHistory(params)).status,'unsupported');
  assert.deepEqual(calls,['push2his.eastmoney.com']);
});
