import assert from 'node:assert/strict';
import test from 'node:test';
import {getHongKongQuote} from '../lib/hk-quote.ts';

function responseFor(code:string,stamp:string,currency='HKD',price='180.25') {
  const fields=Array<string>(76).fill('');
  fields[2]=code;
  fields[3]=price;
  fields[30]=stamp;
  fields[75]=currency;
  return () => Promise.resolve(new Response('v_hk'+code+'="'+fields.join('~')+'";'));
}
const asOf=(time:string)=>()=>Date.parse(time+'+08:00');

test('HK reads both public snapshots in one request and selects the newest valid counter price',async()=>{
  const base=await (await responseFor('00700','2026/03/03 09:45:05','HKD','180')()).text();
  const recent=(await (await responseFor('00700','2026/03/03 10:00:02','HKD','182')()).text()).replace('v_hk','v_r_hk');
  const q=await getHongKongQuote('00700.HK',async url=>{
    assert.equal(String(url),'https://qt.gtimg.cn/q=r_hk00700,hk00700');
    return new Response(recent+'\n'+base);
  },asOf('2026-03-03T10:00:05'));
  assert.equal(q?.price,182);
  assert.equal(q?.time,Date.parse('2026-03-03T10:00:02+08:00')/1000);
});

test('HK and RMB counters keep distinct tickers and currencies; fresh snapshots supply a price only',async()=>{
  const stamp='2026/03/03 10:00:00';
  for(const [code,currency] of [['00700','HKD'],['80700','CNY']]){
    const quote=await getHongKongQuote(code+'.HK',responseFor(code,stamp,currency),asOf('2026-03-03T10:00:35'));
    assert.deepEqual(quote,{market:'hk',symbol:code+'.HK',currency,price:180.25,time:Date.parse('2026-03-03T10:00:00+08:00')/1000,
      venue:'XHKG',provider:'tencent',quality:'observed'});
  }
});

test('HK snapshots reject expired, future, lunch, holiday and incorrectly identified quotes',async()=>{
  for(const [stamp,now] of [
    ['2026/03/03 10:00:00','2026-03-03T10:01:01'],
    ['2026/03/03 10:00:01','2026-03-03T10:00:00'],
    ['2026/03/03 11:59:55','2026-03-03T12:00:10'],
    ['2026/03/03 12:59:50','2026-03-03T13:00:10'],
    ['2026/02/17 10:05:00','2026-02-17T10:05:05'],
  ]) assert.equal(await getHongKongQuote('00700.HK',responseFor('00700',stamp),asOf(now)),null);
  const now=asOf('2026-03-03T10:00:05'),stamp='2026/03/03 10:00:00';
  for(const response of [responseFor('00701',stamp),responseFor('00700',stamp,'EUR'),responseFor('00700',stamp,'HKD','0')]){
    assert.equal(await getHongKongQuote('00700.HK',response,now),null);
  }
});
