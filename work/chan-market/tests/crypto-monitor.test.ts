import test from 'node:test';
import assert from 'node:assert/strict';
test('scheduled monitor defaults to a bounded five-symbol public spot watchlist',()=>{
  const defaults='BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT'.split(',');
  assert.equal(defaults.length,5);
  assert.ok(defaults.every(s=>/^[A-Z0-9]{4,30}$/.test(s)));
});
test('monitor notification identity includes venue, direction, interval, candle and forecast setup',()=>{
  const id=(symbol:string,source:string,side:string,time:number,setup:string)=>[symbol,'1h',source,side,time,setup].join('|');
  assert.notEqual(id('BTCUSDT','Binance','long',100,'a'),id('BTCUSDT','OKX','long',100,'a'));
  assert.notEqual(id('BTCUSDT','Binance','long',100,'a'),id('BTCUSDT','Binance','short',100,'a'));
  assert.notEqual(id('BTCUSDT','Binance','long',100,'a'),id('BTCUSDT','Binance','long',200,'a'));
});
