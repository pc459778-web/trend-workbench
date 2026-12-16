import test from 'node:test';
import assert from 'node:assert/strict';
import {createPerpetualMetricsReader,createOkxPerpetualMetricsReader,getPerpetualMetrics} from '../lib/perpetual-metrics.ts';

const now=1_800_000_000_000;
function fixtures(symbol='BTCUSDT'){
  const flow=Array.from({length:8},(_,i)=>{
    const time=now-((8-i)*300000)-300000;
    return [time,'100','101','99','100.5','20',time+299999,'2010','100','12','1206','0'];
  });
  const oi=Array.from({length:8},(_,i)=>({symbol,sumOpenInterest:'10000',sumOpenInterestValue:String(1_000_000+i*1000),timestamp:now-((7-i)*300000)}));
  const premium={symbol,lastFundingRate:'0.0001',nextFundingTime:now+3600000};
  return {flow,oi,premium};
}
test('maps USD-M futures taker volume, period-end OI and funding rate without mixing spot data',async()=>{
  const data=fixtures();const calls:string[]=[];
  const reader=createPerpetualMetricsReader(async url=>{
    calls.push(url);
    if(url.includes('/fapi/v1/klines'))return new Response(JSON.stringify(data.flow));
    if(url.includes('/futures/data/openInterestHist'))return new Response(JSON.stringify(data.oi));
    if(url.includes('/fapi/v1/premiumIndex'))return new Response(JSON.stringify(data.premium));
    throw new Error('unexpected endpoint');
  },()=>now);
  const result=await reader(new URLSearchParams({symbol:'BTCUSDT',interval:'5m'}));
  assert.equal(result.status,'ready');
  assert.equal(result.venue,'Binance USDⓈ-M');
  assert.equal(result.flow.length,8);
  assert.equal(result.flow[0].takerBuyBase,12);
  assert.equal(result.flow[0].takerSellBase,8);
  assert.equal(result.openInterest[0].timestampBasis,'candle_close');
  assert.equal(result.openInterest.length,8);
  assert.equal(result.fundingRate,0.0001);
  assert.equal(calls.length,3);
  assert.ok(calls.every(url=>url.startsWith('https://fapi.binance.com/')));
});
test('partial endpoint failures never fabricate missing derivative evidence',async()=>{
  const data=fixtures('ETHUSDT');
  const reader=createPerpetualMetricsReader(async url=>{
    if(url.includes('/fapi/v1/klines'))return new Response(JSON.stringify(data.flow));
    if(url.includes('/futures/data/openInterestHist'))return new Response('unavailable',{status:503});
    if(url.includes('/fapi/v1/premiumIndex'))return new Response(JSON.stringify(data.premium));
    throw new Error('unexpected endpoint');
  },()=>now);
  const result=await reader(new URLSearchParams({symbol:'ETHUSDT',interval:'15m'}));
  assert.equal(result.status,'partial');
  assert.equal(result.openInterest.length,0);
  assert.equal(result.fundingRate,0.0001);
  assert.ok(result.warnings.some(x=>x.includes('OI历史')));
});
test('rejects spot pairs and unsupported intervals before network access',async()=>{
  let calls=0;
  const reader=createPerpetualMetricsReader(async()=>{calls++;return new Response('{}');},()=>now);
  await assert.rejects(reader(new URLSearchParams({symbol:'BTCUSDT',interval:'1m'})),RangeError);
  await assert.rejects(reader(new URLSearchParams({symbol:'BTCUSD',interval:'5m'})),RangeError);
  assert.equal(calls,0);
});
test('rejects mismatched symbols and malformed taker volumes from upstream payloads',async()=>{
  const data=fixtures('BTCUSDT');
  data.flow[0][9]='999';
  data.oi[0].symbol='OTHERUSDT';
  data.premium.symbol='OTHERUSDT';
  const reader=createPerpetualMetricsReader(async url=>{
    if(url.includes('/fapi/v1/klines'))return new Response(JSON.stringify(data.flow));
    if(url.includes('/futures/data/openInterestHist'))return new Response(JSON.stringify(data.oi));
    if(url.includes('/fapi/v1/premiumIndex'))return new Response(JSON.stringify(data.premium));
    throw new Error('unexpected endpoint');
  },()=>now);
  const result=await reader(new URLSearchParams({symbol:'BTCUSDT',interval:'5m'}));
  assert.equal(result.flow.length,7);
  assert.equal(result.openInterest.length,7);
  assert.equal(result.fundingRate,null);
  assert.equal(result.status,'partial');
});


test('OKX maps USDT-SWAP public endpoints but never fabricates taker flow or candle-aligned OI',async()=>{
  const calls:string[]=[];
  const reader=createOkxPerpetualMetricsReader(async url=>{
    calls.push(url);
    if(url.includes('/market/candles'))return new Response(JSON.stringify({code:'0',data:[
      [String(now-600000),'100','101','99','100.5','20','20','2010','1'],
      [String(now-300000),'100','101','99','100.5','20','20','2010','0'],
    ]}));
    if(url.includes('/public/open-interest'))return new Response(JSON.stringify({code:'0',data:[
      {instType:'SWAP',instId:'BTC-USDT-SWAP',oi:'1000',oiCcy:'1',oiUsd:'100000',ts:String(now)},
    ]}));
    if(url.includes('/public/funding-rate'))return new Response(JSON.stringify({code:'0',data:[
      {instId:'BTC-USDT-SWAP',fundingRate:'0.0002',nextFundingTime:String(now+3600000)},
    ]}));
    throw new Error('unexpected endpoint');
  },()=>now);
  const result=await reader(new URLSearchParams({symbol:'BTCUSDT',interval:'5m'}));
  assert.equal(result.venue,'OKX USDT-SWAP');
  assert.equal(result.status,'partial');
  assert.equal(result.flow.length,0);
  assert.equal(result.openInterest.length,0);
  assert.equal(result.fundingRate,0.0002);
  assert.equal(result.nextFundingTime,now+3600000);
  assert.ok(result.warnings.some(x=>x.includes('主动买卖流保持缺失')));
  assert.ok(result.warnings.some(x=>x.includes('历史序列')));
  assert.ok(calls.some(url=>url.includes('instId=BTC-USDT-SWAP')));
});

test('OKX missing derivative endpoints degrade independently and preserve unknown evidence',async()=>{
  const reader=createOkxPerpetualMetricsReader(async url=>{
    if(url.includes('/market/candles'))return new Response(JSON.stringify({code:'0',data:[]}));
    if(url.includes('/public/open-interest'))return new Response('offline',{status:503});
    if(url.includes('/public/funding-rate'))return new Response(JSON.stringify({code:'50011',msg:'rate limited',data:[]}));
    throw new Error('unexpected endpoint');
  },()=>now);
  const result=await reader(new URLSearchParams({symbol:'ETHUSDT',interval:'15m'}));
  assert.equal(result.status,'partial');
  assert.equal(result.flow.length,0);
  assert.equal(result.openInterest.length,0);
  assert.equal(result.fundingRate,null);
  assert.ok(result.warnings.some(x=>x.includes('confirm=1')));
  assert.ok(result.warnings.some(x=>x.includes('OI快照暂不可用')));
  assert.ok(result.warnings.some(x=>x.includes('资金费率暂不可用')));
});

test('OKX rejects invalid symbol/interval before network and dispatcher rejects unknown venue',async()=>{
  let calls=0;
  const reader=createOkxPerpetualMetricsReader(async()=>{calls++;return new Response('{}');},()=>now);
  await assert.rejects(reader(new URLSearchParams({symbol:'BTCUSDT',interval:'1m'})),RangeError);
  await assert.rejects(reader(new URLSearchParams({symbol:'BTCUSD',interval:'5m'})),RangeError);
  await assert.rejects(getPerpetualMetrics(new URLSearchParams({symbol:'BTCUSDT',interval:'5m',venue:'unknown'})),RangeError);
  assert.equal(calls,0);
});
