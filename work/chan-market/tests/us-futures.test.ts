import test from 'node:test';
import assert from 'node:assert/strict';
import {getUsFuturesCandles} from '../lib/commodity-data.ts';
import {normalizeUsFuturesSymbol, searchUsFutures} from '../lib/us-futures-catalog.ts';
import {getLicensedLiveQuote} from '../lib/licensed-live-quote.ts';
import {yahooFutureContract} from '../lib/future-contract.ts';
import {quotePeriodBounds,selectQuoteOverlay} from '../lib/quote-overlay.ts';
import {getWorkbenchLiveQuote,getOlderHistory} from '../lib/market-data.ts';

const time=Date.parse('2026-11-18T14:32:00Z')/1000;
const meta={symbol:'ES=F',exchangeName:'CME',instrumentType:'FUTURE',currency:'USD',
  exchangeTimezoneName:'America/New_York',shortName:'E-Mini S&P 500 Dec 26',dataGranularity:'1m'};

function chart(info:Record<string,unknown>,times=[time]) {
  const column=(price:number)=>times.map(()=>price);
  return Response.json({chart:{result:[{meta:info,timestamp:times,indicators:{quote:[
    {open:column(6150),high:column(6160),low:column(6140),close:column(6152),volume:column(208)},
  ]}}]}});
}

test('S&P and Nasdaq E-mini futures have distinct market IDs and resolve only listed quarterly contracts',()=>{
  assert.deepEqual(searchUsFutures('纳指').map(i=>i.id),['usf:NQ=F']);
  assert.equal(normalizeUsFuturesSymbol('S&P 500'),'ES=F');
  assert.equal(normalizeUsFuturesSymbol('^GSPC'),null);
  assert.equal(yahooFutureContract('ES=F',meta),'ESZ26');
  assert.equal(yahooFutureContract('NQ=F',{...meta,symbol:'NQ=F',shortName:'Nasdaq 100 Mar 27'}),'NQH27');
  for(const changed of [{shortName:'Micro E-mini S&P 500 Dec 26'},{shortName:'E-Mini S&P 500 Apr 26'},{exchangeName:'NMS'},{symbol:'SPY'}])
    assert.equal(yahooFutureContract('ES=F',{...meta,...changed}),undefined);
});

test('CME futures reject an ETF, index, wrong exchange, timezone, symbol and currency; maintenance rows are discarded',async()=>{
  for(const change of [{instrumentType:'ETF'},{instrumentType:'INDEX'},{currency:'CNY'},{symbol:'NQ=F'},{exchangeName:'CMX'},{exchangeTimezoneName:'Asia/Shanghai'}]){
    await assert.rejects(()=>getUsFuturesCandles('ES=F','1m',20,async()=>chart({...meta,...change}),time*1000),/核验/);
  }
  const times=['2026-11-17T21:59Z','2026-11-17T22:00Z','2026-11-17T22:59Z','2026-11-17T23:00Z'].map(t=>Date.parse(t)/1000);
  const result=await getUsFuturesCandles('ES=F','1m',20,async()=>chart(meta,times),time*1000);
  assert.deepEqual(result.candles.map(b=>b.time),[times[0],times[3]]);
  assert.equal(result.instrument.contract,'ESZ26');
  assert.equal(result.instrument.market,'usf');
});

test('an entitled live quote must identify the same CME quarter, currency and venue',async()=>{
  const chartData=await getUsFuturesCandles('ES=F','1m',20,async()=>chart(meta),time*1000);
  const result=await getLicensedLiveQuote('usf','ES=F','1d',{env:{BARCHART_API_KEY:'test'},contract:'ESZ26',nowMs:time*1000,
    fetcher:async(_,init)=>{
      assert.equal(new URLSearchParams(String(init?.body)).get('symbols'),'ESZ26');
      return Response.json({status:{code:200},results:[{symbol:'ESZ26',exchange:'CME',mode:'R',tradeDate:'2026-11-18',
        tradeTimestamp:'2026-11-18T14:32:00Z',lastPrice:6152,open:6150,high:6160,low:6140,volume:208}]});
    }});
  assert.equal(result.status,'quote');
  if(result.status!=='quote')return;
  assert.equal(result.quote.venue,'CME');
  assert.equal(selectQuoteOverlay(chartData,result.quote,time*1000)?.price,6152);
  for(const change of [{venue:'COMEX'},{contract:'ESU26'},{currency:'HKD'},{market:'us'}])
    assert.equal(selectQuoteOverlay(chartData,{...result.quote,...change},time*1000),null);
  assert.equal(quotePeriodBounds('usf','1m',Date.parse('2026-11-18T22:30:00Z')/1000),null);
  assert.deepEqual(await getLicensedLiveQuote('usf','ES=F','1m',{env:{}}),{status:'unconfigured'});
});

test('public workbench rejects malformed contracts and never requests licensed futures quotes',async t=>{
  const day='2026-11-18',snapshotTime=Date.parse(day+'T14:32:00Z');
  let current=snapshotTime;
  t.mock.method(Date,'now',()=>current);
  const parameters=(contract:string)=>new URLSearchParams({market:'usf',symbol:'NQ',interval:'1d',contract});
  const requests=t.mock.method(globalThis,'fetch',async()=>{throw new Error('Unexpected request');});
  const live=await getWorkbenchLiveQuote(parameters('NQZ26'));
  assert.equal(live.status,'unconfigured');
  assert.equal(live.market,'usf');
  assert.equal(live.symbol,'NQ=F');
  for(const invalid of ['ESZ26','NQF27']){
    await assert.rejects(()=>getWorkbenchLiveQuote(parameters(invalid)),/报价参数/);
    await assert.rejects(()=>getOlderHistory(parameters(invalid)),/历史合约月份/);
  }
  current=Date.parse(day+'T22:30:00Z');
  assert.equal((await getWorkbenchLiveQuote(parameters('NQZ26'))).status,'closed');
  assert.equal(requests.mock.callCount(),0);
});
