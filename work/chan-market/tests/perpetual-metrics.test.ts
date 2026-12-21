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



function okxFixture() {
  const times = Array.from({length: 5}, (_, i) => now - (5 - i) * 300000);
  const candles = [
    [String(now),'100','101','99','100','10','10','1000','0'],
    ...times.slice().reverse().map(t =>
      [String(t),'100','101','99','100','10','10','1000','1'])
  ];
  const trades = times.map((t, i) => ({
    tradeId: String(100 + i),
    px: '100',
    sz: '2',
    side: i % 2 ? 'sell' : 'buy',
    ts: String(t + 1000)
  }));
  return { times, candles, trades };
}

function okxResponse(data: unknown, code = '0') {
  return new Response(JSON.stringify({code, data}));
}

function okxMetadata() {
  return [{
    instId: 'BTC-USDT-SWAP',
    state: 'live',
    settleCcy: 'USDT',
    ctType: 'linear',
    ctValCcy: 'BTC',
    ctVal: '0.01',
    ctMult: '1'
  }];
}

function okxFunding() {
  return [{
    instId: 'BTC-USDT-SWAP',
    settFundingRate: '0.0002',
    nextFundingTime: String(now + 3600000)
  }];
}

function okxTicker() {
  return [{instId:'BTC-USDT-SWAP',last:'100.75',ts:String(now)}];
}


test('OKX merges trades received while history pagination is running', async () => {
  const f = okxFixture();
  const subscribedAt = f.times[2] + 500;
  let snapshots = 0;
  const page = [
    ...Array.from({length: 99}, (_, i) => ({
      ...f.trades[0],
      tradeId: 'during-history-' + i,
      ts: String(subscribedAt + 1000 + i)
    })),
    {...f.trades[0], tradeId: 'history-boundary', ts: String(f.times[0] - 1)}
  ];
  const reader = createOkxPerpetualMetricsReader(async url => {
    if (url.includes('/market/candles')) return okxResponse(f.candles);
    if (url.includes('/public/instruments')) return okxResponse(okxMetadata());
    if (url.includes('/market/history-trades')) return okxResponse(page);
    if (url.includes('/public/funding-rate')) return okxResponse(okxFunding());
    if (url.includes('/market/ticker')) return okxResponse(okxTicker());
    throw new Error('unexpected endpoint ' + url);
  }, () => now, undefined, () => {
    snapshots++;
    return {
      subscribedAt,
      trades: snapshots === 1 ? [] : [{
        tradeId: 'arrived-during-pagination',
        time: f.times[4] + 1000,
        baseSize: 0.02,
        side: 'buy'
      }]
    };
  });
  const result = await reader(new URLSearchParams({symbol:'BTCUSDT', interval:'5m'}));
  assert.equal(snapshots, 2);
  assert.equal(result.flow.length, 5);
  assert.equal(result.flow[4].takerBuyBase, 0.02);
});

test('OKX rejects history/live merge when the live subscription changes during pagination', async () => {
  const f = okxFixture();
  const subscribedAt = f.times[2] + 500;
  let snapshots = 0;
  const page = [
    ...Array.from({length: 99}, (_, i) => ({
      ...f.trades[0],
      tradeId: 'reconnect-history-' + i,
      ts: String(subscribedAt + 1000 + i)
    })),
    {...f.trades[0], tradeId: 'reconnect-boundary', ts: String(f.times[0] - 1)}
  ];
  const reader = createOkxPerpetualMetricsReader(async url => {
    if (url.includes('/market/candles')) return okxResponse(f.candles);
    if (url.includes('/public/instruments')) return okxResponse(okxMetadata());
    if (url.includes('/market/history-trades')) return okxResponse(page);
    if (url.includes('/public/funding-rate')) return okxResponse(okxFunding());
    if (url.includes('/market/ticker')) return okxResponse(okxTicker());
    throw new Error('unexpected endpoint ' + url);
  }, () => now, undefined, () => {
    snapshots++;
    return {
      subscribedAt: subscribedAt + (snapshots === 1 ? 0 : 5000),
      trades: []
    };
  });
  const result = await reader(new URLSearchParams({symbol:'BTCUSDT', interval:'5m'}));
  assert.equal(snapshots, 2);
  assert.equal(result.flow.length, 0);
  assert.ok(result.warnings.some(x => x.includes('中断或重新订阅')));
});

test('OKX background history accepts a late live subscription when latest-page IDs overlap', async () => {
  const f = okxFixture();
  let snapshots = 0;
  const sharedId = 'cached-history-trade';
  const reader = createOkxPerpetualMetricsReader(async url => {
    if (url.includes('/market/candles')) return okxResponse(f.candles);
    if (url.includes('/public/instruments')) return okxResponse(okxMetadata());
    if (url.includes('/public/funding-rate')) return okxResponse(okxFunding());
    if (url.includes('/market/ticker')) return okxResponse(okxTicker());
    throw new Error('unexpected endpoint ' + url);
  }, () => now, undefined, () => {
    snapshots++;
    return {
      subscribedAt: f.times[0] + 1,
      trades: [{
        tradeId: sharedId,
        time: f.times[0] + 100,
        baseSize: 0.02,
        side: 'buy' as const
      }]
    };
  }, async () => ({
    complete: true,
    latestFresh: true,
    latestTradeIds: [sharedId],
    trades: [{
      tradeId: sharedId,
      time: f.times[0] + 100,
      baseSize: 0.02,
      side: 'buy' as const
    }],
    pagesCursor: undefined,
    error: undefined
  }));

  const result = await reader(new URLSearchParams({
    symbol: 'BTCUSDT', interval: '5m'
  }));
  assert.equal(snapshots, 2);
  assert.equal(result.flow.length, 5);
  assert.equal(result.flow[0].takerBuyBase, 0.02);
});

function backgroundOverlapReader(f: ReturnType<typeof okxFixture>, liveTradeId: string | null) {
  let snapshots = 0;
  const reader = createOkxPerpetualMetricsReader(async url => {
    if (url.includes('/market/candles')) return okxResponse(f.candles);
    if (url.includes('/public/instruments')) return okxResponse(okxMetadata());
    if (url.includes('/public/funding-rate')) return okxResponse(okxFunding());
    if (url.includes('/market/ticker')) return okxResponse(okxTicker());
    throw new Error('unexpected endpoint ' + url);
  }, () => now, undefined, () => {
    snapshots++;
    return {
      subscribedAt: f.times[0] - 1000,
      trades: liveTradeId ? [{
        tradeId: liveTradeId, time: f.times[4] + 1000,
        baseSize: 0.02, side: 'buy' as const
      }] : []
    };
  }, async () => ({
    complete: true, latestFresh: true,
    latestTradeIds: ['shared-latest-trade'],
    trades: [{
      tradeId: 'shared-latest-trade', time: f.times[4] + 1000,
      baseSize: 0.02, side: 'buy' as const
    }],
    pagesCursor: undefined, error: undefined
  }));
  return { reader, get snapshots() { return snapshots; } };
}

test('OKX background history accepts matching latest-page and live-trade IDs', async () => {
  const f = okxFixture();
  const setup = backgroundOverlapReader(f, 'shared-latest-trade');
  const result = await setup.reader(new URLSearchParams({symbol:'BTCUSDT',interval:'5m'}));
  assert.equal(setup.snapshots, 2);
  assert.equal(result.flow.length, 5);
  assert.equal(result.flow[4].takerBuyBase, 0.02);
});

test('OKX background history rejects latest-page and live-trade ID mismatch', async () => {
  const f = okxFixture();
  const setup = backgroundOverlapReader(f, 'different-live-trade');
  const result = await setup.reader(new URLSearchParams({symbol:'BTCUSDT',interval:'5m'}));
  assert.equal(setup.snapshots, 1);
  assert.equal(result.flow.length, 0);
  assert.ok(result.warnings.some(x => x.includes('没有ID交集')));
});

test('OKX background history rejects an empty live snapshot', async () => {
  const f = okxFixture();
  const setup = backgroundOverlapReader(f, null);
  const result = await setup.reader(new URLSearchParams({symbol:'BTCUSDT',interval:'5m'}));
  assert.equal(setup.snapshots, 1);
  assert.equal(result.flow.length, 0);
  assert.ok(result.warnings.some(x => x.includes('没有ID交集')));
});

test('OKX aggregates real paginated history trades using validated contract size', async () => {
  const f = okxFixture();
  const calls: string[] = [];
  const pageTrades = [
    ...f.trades,
    ...Array.from({length: 94}, (_, i) => ({
      ...f.trades[0],
      tradeId: `aggregate-padding-${i}`,
      ts: String(f.times[4] + 1000 + i)
    })),
    {
      ...f.trades[0],
      tradeId: 'aggregate-oldest-boundary',
      ts: String(f.times[0] - 1)
    }
  ];
  const reader = createOkxPerpetualMetricsReader(async url => {
    calls.push(url);
    if (url.includes('/market/candles')) return okxResponse(f.candles);
    if (url.includes('/public/instruments')) return okxResponse(okxMetadata());
    if (url.includes('/market/history-trades')) return okxResponse(pageTrades);
    if (url.includes('/public/funding-rate')) return okxResponse(okxFunding());
    if (url.includes('/market/ticker')) return okxResponse(okxTicker());
    throw new Error('unexpected endpoint ' + url);
  }, () => now);

  const result = await reader(new URLSearchParams({
    symbol:'BTCUSDT', interval:'5m'
  }));

  assert.equal(result.venue, 'OKX USDT-SWAP');
  assert.equal(result.status, 'partial');
  assert.equal(result.flow.length, 5);
  assert.equal(result.flow[0].takerBuyBase, 0.02);
  assert.equal(result.flow[1].takerSellBase, 0.02);
  assert.equal(result.openInterest.length, 0);
  assert.equal(result.fundingRate, 0.0002);
  assert.equal(result.referencePrice, 100.75);
  assert.equal(result.referencePriceAsOf, now);
  assert.ok(calls.some(url => url.includes('/market/history-trades')));
  assert.ok(calls.every(url => url.startsWith('https://us.okx.com/')));
  assert.ok(!result.warnings.some(x => x.includes('历史OI')));
});

test('OKX paginates older trades and deduplicates trade IDs', async () => {
  const f = okxFixture();
  const first = [...f.trades].reverse();
  while (first.length < 100) {
    const i = first.length;
    first.push({
      ...f.trades[0],
      tradeId: `padding-${i}`,
      ts: String(f.times[0] + 1000 + i)
    });
  }
  const second = [{
    ...f.trades[0]
  }, {
    ...f.trades[0],
    tradeId: 'older-boundary',
    ts: String(f.times[0] - 1)
  }];
  let page = 0;
  let secondUrl = '';
  const reader = createOkxPerpetualMetricsReader(async url => {
    if (url.includes('/market/candles')) return okxResponse(f.candles);
    if (url.includes('/public/instruments')) return okxResponse(okxMetadata());
    if (url.includes('/market/history-trades')) {
      page++;
      if (page === 1) return okxResponse(first);
      secondUrl = url;
      return okxResponse(second);
    }
    if (url.includes('/public/funding-rate')) return okxResponse(okxFunding());
    if (url.includes('/market/ticker')) return okxResponse(okxTicker());
    throw new Error('unexpected endpoint');
  }, () => now);

  const result = await reader(new URLSearchParams({
    symbol:'BTCUSDT', interval:'5m'
  }));
  assert.equal(page, 2);
  assert.ok(secondUrl.includes('after='));
  assert.equal(result.flow.length, 5);
});

test('OKX falls back to complete paginated history when live flow is incomplete', async () => {
  const f = okxFixture();
  const firstPage = [...f.trades, ...Array.from({length:95}, (_,i) => ({
    ...f.trades[0], tradeId:`fallback-padding-${i}`,
    ts:String(f.times[4]+2000+i)
  }))];
  const boundaryPage = [{
    ...f.trades[0], tradeId:'fallback-oldest-boundary',
    ts:String(f.times[0]-1)
  }];
  let pages=0, providerCalls=0;
  const reader=createOkxPerpetualMetricsReader(async url => {
    if(url.includes('/market/candles')) return okxResponse(f.candles);
    if(url.includes('/public/instruments')) return okxResponse(okxMetadata());
    if(url.includes('/market/history-trades')) {
      pages++;
      return okxResponse(pages===1 ? firstPage : boundaryPage);
    }
    if(url.includes('/public/funding-rate')) return okxResponse(okxFunding());
    if(url.includes('/market/ticker')) return okxResponse(okxTicker());
    throw new Error('unexpected endpoint '+url);
  }, () => now, () => {
    providerCalls++;
    return [];
  });
  const result=await reader(new URLSearchParams({symbol:'BTCUSDT',interval:'5m'}));
  assert.equal(providerCalls,1);
  assert.equal(pages,2);
  assert.equal(result.flow.length,5);
  assert.equal(result.flow[0].takerBuyBase,0.02);
  assert.equal(result.flow[1].takerSellBase,0.02);
  assert.ok(!result.warnings.some(x=>x.includes('实时成交采集尚未连续覆盖')));
});

test('OKX stops history pagination when the 12-second total budget expires', async () => {
  const f = okxFixture();
  let clock = now;
  let pages = 0;
  const firstPage = Array.from({length: 100}, (_, i) => ({
    ...f.trades[4],
    tradeId: String(1000 + i),
    ts: String(f.times[4] + 1000 + i)
  }));
  const reader = createOkxPerpetualMetricsReader(async url => {
    if (url.includes('/market/candles')) return okxResponse(f.candles);
    if (url.includes('/public/instruments')) return okxResponse(okxMetadata());
    if (url.includes('/market/history-trades')) {
      pages++;
      clock += 13_000;
      return okxResponse(firstPage);
    }
    if (url.includes('/public/funding-rate')) return okxResponse(okxFunding());
    if (url.includes('/market/ticker')) return okxResponse(okxTicker());
    throw new Error('unexpected endpoint');
  }, () => clock);

  const result = await reader(new URLSearchParams({
    symbol: 'BTCUSDT', interval: '5m'
  }));
  assert.equal(pages, 1);
  assert.equal(result.flow.length, 0);
  assert.ok(result.warnings.some(x => x.includes('12秒总时间预算')));
});

test('OKX continues history pagination beyond 20 pages when needed', async () => {
  const f = okxFixture();
  let pages = 0;
  const reader = createOkxPerpetualMetricsReader(async url => {
    if (url.includes('/market/candles')) return okxResponse(f.candles);
    if (url.includes('/public/instruments')) return okxResponse(okxMetadata());
    if (url.includes('/market/history-trades')) {
      pages++;
      const reachesBoundary = pages === 21;
      const page = Array.from({length: 100}, (_, i) => ({
        ...f.trades[4],
        tradeId: String(100000 + pages * 100 + i),
        ts: String(reachesBoundary ? f.times[0] + i : f.times[4] + 1000 + i)
      }));
      return okxResponse(page);
    }
    if (url.includes('/public/funding-rate')) return okxResponse(okxFunding());
    if (url.includes('/market/ticker')) return okxResponse(okxTicker());
    throw new Error('unexpected endpoint');
  }, () => now);

  const result = await reader(new URLSearchParams({
    symbol: 'BTCUSDT', interval: '5m'
  }));

  assert.equal(pages, 21);
  assert.equal(result.flow.length, 5);
  assert.ok(!result.warnings.some(x => x.includes('分页上限')));
});

test('OKX rejects incomplete history coverage instead of publishing partial flow', async () => {
  const f = okxFixture();
  const reader = createOkxPerpetualMetricsReader(async url => {
    if (url.includes('/market/candles')) return okxResponse(f.candles);
    if (url.includes('/public/instruments')) return okxResponse(okxMetadata());
    if (url.includes('/market/history-trades')) return okxResponse(
      f.trades.slice(1)
    );
    if (url.includes('/public/funding-rate')) return okxResponse(okxFunding());
    if (url.includes('/market/ticker')) return okxResponse(okxTicker());
    throw new Error('unexpected endpoint');
  }, () => now);

  const result = await reader(new URLSearchParams({
    symbol:'BTCUSDT', interval:'5m'
  }));
  assert.equal(result.flow.length, 0);
  assert.ok(result.warnings.some(x => x.includes('未覆盖最早目标K线')));
});

test('OKX starts live trade collection when candles are unavailable', async () => {
  const providerCalls: Array<{
    instId: string;
    interval: string;
    bars: number[];
  }> = [];

  const reader = createOkxPerpetualMetricsReader(async url => {
    if (url.includes('/market/candles')) return okxResponse([]);
    if (url.includes('/public/instruments')) return okxResponse(okxMetadata());
    if (url.includes('/public/funding-rate')) return okxResponse(okxFunding());
    if (url.includes('/market/ticker')) return okxResponse(okxTicker());
    throw new Error('unexpected endpoint ' + url);
  }, () => now, (instId, interval, _ctVal, _ctMult, bars) => {
    providerCalls.push({ instId, interval, bars });
    return [];
  });

  const result = await reader(new URLSearchParams({
    symbol: 'BTCUSDT',
    interval: '5m'
  }));

  assert.equal(providerCalls.length, 1);
  assert.equal(providerCalls[0].instId, 'BTC-USDT-SWAP');
  assert.equal(providerCalls[0].interval, '5m');
  assert.deepEqual(providerCalls[0].bars, []);
  assert.equal(result.flow.length, 0);
  assert.ok(result.warnings.some(x => x.includes('K线')));
});

test('OKX refuses invalid contract metadata and keeps OI historical series empty', async () => {
  const f = okxFixture();
  const badMeta = okxMetadata().map(x => ({...x, ctValCcy:'quote'}));
  const reader = createOkxPerpetualMetricsReader(async url => {
    if (url.includes('/market/candles')) return okxResponse(f.candles);
    if (url.includes('/public/instruments')) return okxResponse(badMeta);
    if (url.includes('/market/history-trades')) throw new Error('must not request trades');
    if (url.includes('/public/funding-rate')) return okxResponse(okxFunding());
    if (url.includes('/market/ticker')) return okxResponse(okxTicker());
    throw new Error('unexpected endpoint');
  }, () => now);

  const result = await reader(new URLSearchParams({
    symbol:'BTCUSDT', interval:'5m'
  }));
  assert.equal(result.flow.length, 0);
  assert.equal(result.openInterest.length, 0);
  assert.ok(result.warnings.some(x => x.includes('合约规格')));
});

test('OKX endpoint failures degrade independently without fabricating evidence', async () => {
  const reader = createOkxPerpetualMetricsReader(async url => {
    if (url.includes('/market/candles')) return okxResponse([]);
    if (url.includes('/public/instruments')) return okxResponse([]);
    if (url.includes('/market/history-trades')) throw new Error('unexpected');
    if (url.includes('/public/funding-rate')) return new Response('offline',{status:503});
    if (url.includes('/market/ticker')) return new Response('offline',{status:503});
    throw new Error('unexpected endpoint');
  }, () => now);

  const result = await reader(new URLSearchParams({
    symbol:'ETHUSDT', interval:'15m'
  }));
  assert.equal(result.status, 'unavailable');
  assert.equal(result.flow.length, 0);
  assert.equal(result.openInterest.length, 0);
  assert.equal(result.fundingRate, null);
  assert.ok(result.warnings.some(x => x.includes('confirm=1') || x.includes('K线')));
});

test('OKX rejects invalid symbol and interval before network access', async () => {
  let calls = 0;
  const reader = createOkxPerpetualMetricsReader(async () => {
    calls++;
    return new Response('{}');
  }, () => now);
  await assert.rejects(reader(new URLSearchParams({
    symbol:'BTCUSDT', interval:'1m'
  })), RangeError);
  await assert.rejects(reader(new URLSearchParams({
    symbol:'BTCUSD', interval:'5m'
  })), RangeError);
  await assert.rejects(getPerpetualMetrics(new URLSearchParams({
    symbol:'BTCUSDT', interval:'5m', venue:'unknown'
  })), RangeError);
  assert.equal(calls, 0);
});
