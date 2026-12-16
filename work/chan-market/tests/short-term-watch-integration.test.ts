import test from 'node:test';
import assert from 'node:assert/strict';
import {createWatchMonitor,selectWatchInstruments,selectDerivativeInstruments,prioritizeWatchPolling,MAX_WATCH_INSTRUMENTS,MAX_DERIVATIVES_INSTRUMENTS,type WatchSnapshot} from '../lib/watch-monitor.ts';
import type {Instrument,MarketData} from '../lib/market-types.ts';

const now=Date.parse('2026-11-13T10:00:30Z');
const instrument:Instrument={id:'crypto:BTCUSDT',symbol:'BTCUSDT',name:'Bitcoin',market:'crypto',exchange:'Binance',currency:'USDT'};
function feed():MarketData {
  const end=Math.floor(now/300000)*300;
  return {
    instrument,interval:'5m',source:'Binance',asOf:new Date(now).toISOString(),
    adjustment:'原始成交价格，不复权',delayNotice:'',warnings:[],availableIntervals:['5m','15m','1h'],
    candles:Array.from({length:800},(_,i)=>{
      const close=100+i*0.02;
      return {time:end-(799-i)*300,open:close-0.02,high:close+0.05,low:close-0.05,close,
        volume:i>=794?180:100,closed:i<799};
    }),
  };
}
test('5m watch snapshots include candidates only after complete higher-timeframe evidence is derived',async()=>{
  const snapshots:WatchSnapshot[]=[];
  const monitor=createWatchMonitor({
    watchlist:[instrument],interval:'5m',now:()=>now,onSnapshot:s=>snapshots.push(s),
    fetcher:async()=>new Response(JSON.stringify(feed())),
  });
  monitor.start();
  await new Promise<void>(resolve=>setImmediate(resolve));
  monitor.stop();
  assert.equal(snapshots.length,1);
  const snapshot=snapshots[0];
  assert.ok(snapshot.candidates);
  const candidate=snapshot.candidates!.find(x=>x.family==='momentum-burst'&&x.side==='long');
  assert.ok(candidate);
  assert.equal(candidate.status,'watch');
  assert.equal(candidate.asOf,snapshot.data.candles.filter(bar=>bar.closed===true).at(-1)!.time);
  assert.ok(candidate.warnings.some(x=>x.includes('主动买卖流')));
  assert.ok(candidate.asOf<snapshot.data.candles.at(-1)!.time);
});

test('stale watch snapshots never publish short-term candidates',async()=>{
  const snapshots:WatchSnapshot[]=[];
  const stale=feed();stale.asOf=new Date(now-60*60*1000).toISOString();
  const monitor=createWatchMonitor({
    watchlist:[instrument],interval:'5m',now:()=>now,onSnapshot:s=>snapshots.push(s),
    fetcher:async()=>new Response(JSON.stringify(stale)),
  });
  monitor.start();
  await new Promise<void>(resolve=>setImmediate(resolve));
  monitor.stop();
  assert.equal(snapshots.length,1);
  assert.equal(snapshots[0].health.allowSignals,false);
  assert.equal(snapshots[0].candidates,undefined);
});

test('watch monitor enriches candidates with timestamp-aligned futures flow, OI and funding',async()=>{
  const snapshots:WatchSnapshot[]=[];
  const data=feed();
  const closed=data.candles.filter(bar=>bar.closed===true);
  const metrics={
    symbol:'BTCUSDT',venue:'Binance USDⓈ-M',interval:'5m',status:'ready',asOf:now,
    flow:closed.slice(-5).map(bar=>({time:bar.time,takerBuyBase:70,takerSellBase:30})),
    openInterest:[
      {time:closed.at(-6)!.time+300,openInterestUsd:1_000_000,timestampBasis:'candle_close'},
      {time:closed.at(-1)!.time+300,openInterestUsd:1_020_000,timestampBasis:'candle_close'},
    ],
    fundingRate:0.0008,nextFundingTime:now+3600000,warnings:[],
  };
  const monitor=createWatchMonitor({
    watchlist:[instrument],interval:'5m',now:()=>now,onSnapshot:s=>snapshots.push(s),
    fetcher:async url=>url.startsWith('/api/perpetual-metrics')
      ?new Response(JSON.stringify(metrics))
      :new Response(JSON.stringify(data)),
  });
  monitor.start();
  await new Promise<void>(resolve=>setImmediate(resolve));
  monitor.stop();
  assert.equal(snapshots.length,1);
  const snapshot=snapshots[0];
  assert.equal(snapshot.perpetual?.venue,'Binance USDⓈ-M');
  assert.equal(snapshot.energy?.oiAligned,true);
  assert.equal(snapshot.energy?.coveragePct,100);
  assert.ok(snapshot.energy?.takerImbalance!>0);
  const candidate=snapshot.candidates?.find(x=>x.family==='momentum-burst'&&x.side==='long');
  assert.ok(candidate);
  assert.equal(candidate.derivativeVenue,'Binance USDⓈ-M');
  assert.ok(candidate.warnings.some(x=>x.includes('资金费率偏正')));
});


test('mis-timestamped futures flow and OI never attach to neighboring spot candles',async()=>{
  const snapshots:WatchSnapshot[]=[];
  const data=feed();
  const closed=data.candles.filter(bar=>bar.closed===true);
  const metrics={
    symbol:'BTCUSDT',venue:'Binance USDⓈ-M',interval:'5m',status:'partial',asOf:now,
    // A one-minute offset is outside the exact candle-open join used for taker flow.
    flow:closed.slice(-5).map(bar=>({time:bar.time+60,takerBuyBase:70,takerSellBase:30})),
    // OI timestamps are deliberately more than the 30-second alignment tolerance away.
    openInterest:[
      {time:closed.at(-6)!.time+300+60,openInterestUsd:1_000_000,timestampBasis:'candle_close'},
      {time:closed.at(-1)!.time+300+60,openInterestUsd:1_020_000,timestampBasis:'candle_close'},
    ],
    fundingRate:null,nextFundingTime:null,warnings:['fixture partial data'],
  };
  const monitor=createWatchMonitor({
    watchlist:[instrument],interval:'5m',now:()=>now,onSnapshot:s=>snapshots.push(s),
    fetcher:async url=>url.startsWith('/api/perpetual-metrics')
      ?new Response(JSON.stringify(metrics))
      :new Response(JSON.stringify(data)),
  });
  monitor.start();
  await new Promise<void>(resolve=>setImmediate(resolve));
  monitor.stop();
  assert.equal(snapshots.length,1);
  const snapshot=snapshots[0];
  assert.equal(snapshot.energy?.takerImbalance,null);
  assert.equal(snapshot.energy?.oiAligned,false);
  assert.ok(snapshot.energy?.coveragePct!==100);
  assert.ok(snapshot.energy?.warnings.some(x=>x.includes('主动买卖成交量')));
  assert.ok(snapshot.energy?.warnings.some(x=>x.includes('OI样本不足')));
  for(const candidate of snapshot.candidates??[]){
    assert.ok(candidate.warnings.some(x=>x.includes('主动买卖流')));
    assert.ok(candidate.warnings.some(x=>x.includes('OI数据缺失')));
  }
});


test('stale perpetual metrics are ignored instead of contributing old funding or energy evidence',async()=>{
  const snapshots:WatchSnapshot[]=[];
  const data=feed(),closed=data.candles.filter(bar=>bar.closed===true);
  const metrics={
    symbol:'BTCUSDT',venue:'Binance USDⓈ-M',interval:'5m',status:'ready',asOf:now-60*60*1000,
    flow:closed.slice(-5).map(bar=>({time:bar.time,takerBuyBase:70,takerSellBase:30})),
    openInterest:[
      {time:closed.at(-6)!.time+300,openInterestUsd:1_000_000,timestampBasis:'candle_close'},
      {time:closed.at(-1)!.time+300,openInterestUsd:1_020_000,timestampBasis:'candle_close'},
    ],
    fundingRate:0.001,nextFundingTime:now+3600000,warnings:[],
  };
  const monitor=createWatchMonitor({
    watchlist:[instrument],interval:'5m',now:()=>now,onSnapshot:s=>snapshots.push(s),
    fetcher:async url=>url.startsWith('/api/perpetual-metrics')
      ?new Response(JSON.stringify(metrics))
      :new Response(JSON.stringify(data)),
  });
  monitor.start();
  await new Promise<void>(resolve=>setImmediate(resolve));
  monitor.stop();
  assert.equal(snapshots.length,1);
  assert.equal(snapshots[0].perpetual,undefined);
  assert.equal(snapshots[0].energy,undefined);
  const candidate=snapshots[0].candidates?.find(x=>x.family==='momentum-burst'&&x.side==='long');
  assert.ok(candidate);
  assert.equal(candidate.fundingRate,undefined);
  assert.ok(candidate.warnings.some(x=>x.includes('合约能量数据不可用')));
});


test('watch monitor consumes aligned OKX contract taker flow and historical OI evidence',async()=>{
  const snapshots:WatchSnapshot[]=[];
  const data=feed(),closed=data.candles.filter(bar=>bar.closed===true);
  const metrics={symbol:'BTCUSDT',venue:'OKX USDT-SWAP',interval:'5m',status:'ready',asOf:now,
    flow:closed.slice(-5).map((bar,i)=>({time:bar.time,takerBuyBase:70+i,takerSellBase:30})),
    openInterest:[
      {time:closed.at(-6)!.time+300,openInterestUsd:1_000_000,timestampBasis:'candle_close'},
      {time:closed.at(-1)!.time+300,openInterestUsd:1_020_000,timestampBasis:'candle_close'},
    ],
    fundingRate:0.0002,nextFundingTime:now+3600000,warnings:[]};
  const urls:string[]=[];
  const monitor=createWatchMonitor({watchlist:[instrument],interval:'5m',perpetualVenue:'okx',now:()=>now,onSnapshot:s=>snapshots.push(s),
    fetcher:async url=>{urls.push(url);return url.startsWith('/api/perpetual-metrics')?new Response(JSON.stringify(metrics)):new Response(JSON.stringify(data));}});
  monitor.start();
  await new Promise<void>(resolve=>setImmediate(resolve));
  monitor.stop();
  assert.equal(snapshots.length,1);
  assert.ok(urls.some(url=>url.includes('venue=okx')));
  assert.equal(snapshots[0].perpetual?.venue,'OKX USDT-SWAP');
  assert.ok(snapshots[0].energy?.takerImbalance!==null);
  assert.equal(snapshots[0].energy?.oiAligned,true);
  assert.ok(Math.abs((snapshots[0].energy?.oiChangePct??0)-2)<1e-9);
  assert.equal(snapshots[0].energy?.coveragePct,100);
});


test('watchlist monitoring accepts up to 100 unique instruments and ignores entries beyond the cap',()=>{
  const items=Array.from({length:25},(_,i)=>({...instrument,id:`crypto:COIN${i}USDT`,symbol:`COIN${i}USDT`}));
  const selected=selectWatchInstruments(items);
  assert.equal(MAX_WATCH_INSTRUMENTS,100);
  assert.equal(selected.length,25);
  assert.deepEqual(selected.map(item=>item.symbol),items.map(item=>item.symbol));
});


test('derivatives enrichment is rate-bounded to the first 20 eligible USDT perpetuals',()=>{
  const items=Array.from({length:35},(_,i)=>({...instrument,id:`crypto:ALT${i}USDT`,symbol:`ALT${i}USDT`}));
  const selected=selectDerivativeInstruments(items);
  assert.equal(MAX_DERIVATIVES_INSTRUMENTS,20);
  assert.equal(selected.length,20);
  assert.deepEqual(selected.map(item=>item.symbol),items.slice(0,20).map(item=>item.symbol));
});


test('polling services derivatives-enriched priority symbols before candle-only symbols while preserving order within each tier',()=>{
  const spot:Instrument={...instrument,id:'crypto:ETHBTC',symbol:'ETHBTC'};
  const watchlist=[spot,...Array.from({length:22},(_,i)=>({...instrument,id:`crypto:ALT${i}USDT`,symbol:`ALT${i}USDT`}))];
  const ordered=prioritizeWatchPolling(watchlist);
  assert.deepEqual(ordered.slice(0,20).map(item=>item.symbol),watchlist.slice(1,21).map(item=>item.symbol));
  assert.deepEqual(ordered.slice(20).map(item=>item.symbol),['ETHBTC','ALT20USDT','ALT21USDT']);
});
