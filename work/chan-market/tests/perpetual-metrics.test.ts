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
  const premium={symbol,lastFundingRate:'0.0001',nextFundingTime:now+3600000,markPrice:'100.25',time:now};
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
  assert.equal(result.referencePrice,100.25);
  assert.equal(result.referencePriceAsOf,now);
  assert.equal(calls.length,3);
  assert.ok(calls.every(url=>url.startsWith('https://fapi.binance.com/')));
});
test('Binance discards stale derivatives samples instead of stamping old data as fresh',async()=>{
  const data=fixtures();
  for(const row of data.flow){row[0]=Number(row[0])-20*300000;row[6]=Number(row[6])-20*300000;}
  for(const row of data.oi)row.timestamp-=20*300000;
  const reader=createPerpetualMetricsReader(async url=>{
    if(url.includes('/fapi/v1/klines'))return new Response(JSON.stringify(data.flow));
    if(url.includes('/futures/data/openInterestHist'))return new Response(JSON.stringify(data.oi));
    if(url.includes('/fapi/v1/premiumIndex'))return new Response(JSON.stringify(data.premium));
    throw new Error('unexpected endpoint');
  },()=>now);
  const result=await reader(new URLSearchParams({symbol:'BTCUSDT',interval:'5m'}));
  assert.equal(result.status,'partial');
  assert.equal(result.flow.length,0);
  assert.equal(result.openInterest.length,0);
  assert.ok(result.warnings.some(x=>x.includes('主动成交量样本已过期')));
  assert.ok(result.warnings.some(x=>x.includes('OI样本已过期')));
});

test('Binance deduplicates derivative timestamps and rejects off-grid and future samples',async()=>{
  const data=fixtures();
  data.flow[1][0]=data.flow[0][0];
  data.flow[2][0]=Number(data.flow[2][0])+10000;data.flow[2][6]=Number(data.flow[2][6])+10000;
  data.flow[3][0]=now+300000;data.flow[3][6]=now+599999;
  data.oi[1].timestamp=data.oi[0].timestamp;
  data.oi[2].timestamp+=10000;
  data.oi[3].timestamp=now+300000;
  const reader=createPerpetualMetricsReader(async url=>{
    if(url.includes('/fapi/v1/klines'))return new Response(JSON.stringify(data.flow));
    if(url.includes('/futures/data/openInterestHist'))return new Response(JSON.stringify(data.oi));
    if(url.includes('/fapi/v1/premiumIndex'))return new Response(JSON.stringify(data.premium));
    throw new Error('unexpected endpoint');
  },()=>now);
  const result=await reader(new URLSearchParams({symbol:'BTCUSDT',interval:'5m'}));
  assert.equal(result.flow.length,5);
  assert.equal(result.openInterest.length,5);
  assert.ok(result.flow.every(x=>x.time<=now/1000));
  assert.ok(result.openInterest.every(x=>x.time<=now/1000));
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


test('OKX maps confirmed-candle-aligned contract taker flow, historical OI and funding',async()=>{
  const calls:string[]=[];
  const t1=now-1500000,t2=now-1200000,t3=now-900000,t4=now-600000,t5=now-300000,t6=now;
  const reader=createOkxPerpetualMetricsReader(async url=>{
    calls.push(url);
    if(url.includes('/market/candles'))return new Response(JSON.stringify({code:'0',data:[
      [String(t6),'100','101','99','100.5','20','20','2010','0'],
      [String(t5),'100','101','99','100.5','20','20','2010','1'],
      [String(t4),'100','101','99','100.5','20','20','2010','1'],
      [String(t3),'100','101','99','100.5','20','20','2010','1'],
      [String(t2),'100','101','99','100.5','20','20','2010','1'],
      [String(t1),'99','101','98','100','18','18','1800','1'],
    ]}));
    if(url.includes('/taker-volume-contract'))return new Response(JSON.stringify({code:'0',data:[
      [String(t5),'8','12'],[String(t4),'8','12'],[String(t3),'8','12'],[String(t2),'8','12'],[String(t1),'6','14'],[String(t6),'100','200'],
    ]}));
    if(url.includes('/open-interest-history'))return new Response(JSON.stringify({code:'0',data:[
      [String(t5),'1000','1','101000'],[String(t1),'900','0.9','90000'],[String(t6),'5000','5','500000'],
    ]}));
    if(url.includes('/public/funding-rate'))return new Response(JSON.stringify({code:'0',data:[
      {instId:'BTC-USDT-SWAP',fundingRate:'0.0099',settFundingRate:'0.0002',settState:'processing',nextFundingTime:String(now+3600000)},
    ]}));
    if(url.includes('/market/ticker'))return new Response(JSON.stringify({code:'0',data:[{instId:'BTC-USDT-SWAP',last:'100.75',ts:String(now)}]}));
    if(url.includes('/market/ticker'))return new Response(JSON.stringify({code:'0',data:[{instId:'BTC-USDT-SWAP',last:'100.75',ts:String(now)}]}));
    throw new Error('unexpected endpoint '+url);
  },()=>now);
  const result=await reader(new URLSearchParams({symbol:'BTCUSDT',interval:'5m'}));
  assert.equal(result.venue,'OKX USDT-SWAP');
  assert.equal(result.status,'partial');
  assert.equal(result.flow.length,5);
  assert.equal(result.flow[0].takerSellBase,6);
  assert.equal(result.flow[0].takerBuyBase,14);
  assert.equal(result.openInterest.length,2);
  assert.equal(result.openInterest[0].openInterestUsd,90000);
  assert.equal(result.openInterest[0].timestampBasis,'unknown');
  assert.equal(result.openInterest[0].time,t1/1000);
  assert.ok(result.warnings.some(x=>x.includes('官方未明确Rubik OI时间戳')));
  assert.equal(result.fundingRate,0.0002);
  assert.equal(result.nextFundingTime,now+3600000);
  assert.equal(result.referencePrice,100.75);
  assert.equal(result.referencePriceAsOf,now);
  assert.ok(calls.some(url=>url.includes('unit=0')));
  assert.ok(calls.some(url=>url.includes('period=5m')));
  assert.ok(calls.every(url=>url.startsWith('https://openapi.okx.com/')));
});

test('OKX discards stale aligned flow and OI samples rather than treating the response as fresh',async()=>{
  const stale=now-20*300000;
  const times=Array.from({length:6},(_,i)=>stale+i*300000);
  const reader=createOkxPerpetualMetricsReader(async url=>{
    if(url.includes('/market/candles'))return new Response(JSON.stringify({code:'0',data:times.map((time,i)=>[
      String(time),'100','101','99','100.5','20','20','2010',i===5?'0':'1'
    ])}));
    if(url.includes('/taker-volume-contract'))return new Response(JSON.stringify({code:'0',data:times.slice(0,5).map(time=>[String(time),'8','12'])}));
    if(url.includes('/open-interest-history'))return new Response(JSON.stringify({code:'0',data:[
      [String(times[1]),'1000','1','100000'],[String(times[4]),'1100','1.1','110000']
    ]}));
    if(url.includes('/public/funding-rate'))return new Response(JSON.stringify({code:'0',data:[
      {instId:'BTC-USDT-SWAP',settFundingRate:'0.0002',nextFundingTime:String(now+3600000)}
    ]}));
    throw new Error('unexpected endpoint');
  },()=>now);
  const result=await reader(new URLSearchParams({symbol:'BTCUSDT',interval:'5m'}));
  assert.equal(result.status,'partial');
  assert.equal(result.flow.length,0);
  assert.equal(result.openInterest.length,0);
  assert.ok(result.warnings.some(x=>x.includes('主动成交量样本已过期')));
  assert.ok(result.warnings.some(x=>x.includes('OI样本已过期')));
});

test('OKX rejects off-grid and future derivative timestamps',async()=>{
  const t1=now-600000,t2=now-300000;
  const reader=createOkxPerpetualMetricsReader(async url=>{
    if(url.includes('/market/candles'))return new Response(JSON.stringify({code:'0',data:[
      [String(now+300000),'100','101','99','100.5','20','20','2010','1'],
      [String(t2),'100','101','99','100.5','20','20','2010','1'],
      [String(t1),'100','101','99','100.5','20','20','2010','1']
    ]}));
    if(url.includes('/taker-volume-contract'))return new Response(JSON.stringify({code:'0',data:[
      [String(t1),'8','12'],[String(t2+10000),'8','12'],[String(now+300000),'8','12']
    ]}));
    if(url.includes('/open-interest-history'))return new Response(JSON.stringify({code:'0',data:[
      [String(t1),'1000','1','100000'],[String(t2+10000),'1100','1.1','110000'],[String(now+300000),'1200','1.2','120000']
    ]}));
    if(url.includes('/public/funding-rate'))return new Response(JSON.stringify({code:'0',data:[
      {instId:'BTC-USDT-SWAP',settFundingRate:'0.0002',nextFundingTime:String(now+3600000)}
    ]}));
    throw new Error('unexpected endpoint');
  },()=>now);
  const result=await reader(new URLSearchParams({symbol:'BTCUSDT',interval:'5m'}));
  assert.equal(result.flow.length,1);
  assert.equal(result.flow[0].time,t1/1000);
  assert.equal(result.openInterest.length,1);
  assert.equal(result.openInterest[0].time,t1/1000);
  assert.ok(result.flow.every(point=>point.time<=now/1000));
  assert.ok(result.openInterest.every(point=>point.time<=now/1000));
});

test('OKX drops unconfirmed and timestamp-mismatched flow/OI rows rather than shifting them to adjacent candles',async()=>{
  const t1=now-600000,t2=now-300000;
  const reader=createOkxPerpetualMetricsReader(async url=>{
    if(url.includes('/market/candles'))return new Response(JSON.stringify({code:'0',data:[
      [String(t2),'100','101','99','100.5','20','20','2010','1'],
      [String(t1),'99','101','98','100','18','18','1800','1'],
    ]}));
    if(url.includes('/taker-volume-contract'))return new Response(JSON.stringify({code:'0',data:[
      [String(t1+60000),'8','12'],[String(t2),'8','12'],
    ]}));
    if(url.includes('/open-interest-history'))return new Response(JSON.stringify({code:'0',data:[
      [String(t1+60000),'1000','1','100000'],[String(t2),'1100','1.1','110000'],
    ]}));
    if(url.includes('/public/funding-rate'))return new Response(JSON.stringify({code:'0',data:[
      {instId:'BTC-USDT-SWAP',fundingRate:'0.0002',nextFundingTime:String(now+3600000)},
    ]}));
    throw new Error('unexpected endpoint');
  },()=>now);
  const result=await reader(new URLSearchParams({symbol:'BTCUSDT',interval:'5m'}));
  assert.equal(result.status,'partial');
  assert.equal(result.fundingRate,null);
  assert.ok(result.warnings.some(x=>x.includes('settFundingRate')));
  assert.equal(result.flow.length,1);
  assert.equal(result.flow[0].time,t2/1000);
  assert.equal(result.openInterest.length,1);
  assert.equal(result.openInterest[0].time,t2/1000);
  assert.equal(result.openInterest[0].timestampBasis,'unknown');
  assert.ok(result.warnings.some(x=>x.includes('至少两根已收盘K线')));
});

test('OKX endpoint failures degrade independently without fabricating flow or OI',async()=>{
  const reader=createOkxPerpetualMetricsReader(async url=>{
    if(url.includes('/market/candles'))return new Response(JSON.stringify({code:'0',data:[]}));
    if(url.includes('/taker-volume-contract'))return new Response('offline',{status:503});
    if(url.includes('/open-interest-history'))return new Response(JSON.stringify({code:'50011',msg:'rate limited',data:[]}));
    if(url.includes('/public/funding-rate'))return new Response(JSON.stringify({code:'50011',msg:'rate limited',data:[]}));
    throw new Error('unexpected endpoint');
  },()=>now);
  const result=await reader(new URLSearchParams({symbol:'ETHUSDT',interval:'15m'}));
  assert.equal(result.status,'unavailable');
  assert.equal(result.flow.length,0);
  assert.equal(result.openInterest.length,0);
  assert.equal(result.fundingRate,null);
  assert.ok(result.warnings.some(x=>x.includes('confirm=1')));
  assert.ok(result.warnings.some(x=>x.includes('主动买卖量历史暂不可用')));
  assert.ok(result.warnings.some(x=>x.includes('OI历史暂不可用')));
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


test('OKX undocumented OI timestamp boundary cannot make derivatives evidence ready',async()=>{
  const candleTime=now-300000;
  const reader=createOkxPerpetualMetricsReader(async url=>{
    if(url.includes('/market/candles'))return new Response(JSON.stringify({code:'0',data:[
      [String(candleTime),'100','101','99','100.5','20','20','2010','1'],
      [String(candleTime-300000),'100','101','99','100.5','20','20','2010','1'],
    ]}));
    if(url.includes('/taker-volume-contract'))return new Response(JSON.stringify({code:'0',data:[
      [String(candleTime),'8','12'],[String(candleTime-300000),'8','12'],
      [String(candleTime-600000),'8','12'],[String(candleTime-900000),'8','12'],
      [String(candleTime-1200000),'8','12'],
    ]}));
    if(url.includes('/open-interest-history'))return new Response(JSON.stringify({code:'0',data:[
      [String(candleTime),'1000','1','100000'],[String(candleTime-300000),'900','0.9','90000'],
    ]}));
    if(url.includes('/public/funding-rate'))return new Response(JSON.stringify({code:'0',data:[
      {instId:'BTC-USDT-SWAP',settFundingRate:'0.0002',nextFundingTime:String(now+3600000)},
    ]}));
    throw new Error('unexpected endpoint');
  },()=>now);
  const result=await reader(new URLSearchParams({symbol:'BTCUSDT',interval:'5m'}));
  assert.equal(result.status,'partial');
  assert.equal(result.openInterest.length,2);
  assert.ok(result.openInterest.every(point=>point.timestampBasis==='unknown'));
  assert.ok(result.warnings.some(x=>x.includes('不参与能量评分')));
});
