import test from 'node:test';
import assert from 'node:assert/strict';
import {createWatchMonitor,type WatchSnapshot} from '../lib/watch-monitor.ts';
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
