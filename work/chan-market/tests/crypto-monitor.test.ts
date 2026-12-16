import test from 'node:test';
import assert from 'node:assert/strict';
import { cryptoMonitorNotificationId, deliverMonitorNotification, isAlignedMonitorForecast, isConfirmedCloseTrigger, latestTwoClosedCandles, monitorRiskReward, hasStructuralTargets, parseMonitorSymbols, isRecentClosedCandle, onlyClosedMonitorCandles } from '../lib/crypto-monitor-rules.ts';

test('scheduled monitor defaults to a bounded five-symbol public spot watchlist',()=>{
  const defaults='BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT'.split(',');
  assert.equal(defaults.length,5);
  assert.ok(defaults.every(s=>/^[A-Z0-9]{4,30}$/.test(s)));
});

test('confirmed long signal requires a close crossing the trigger inside the zone',()=>{
  const base={direction:'long' as const,priorClose:99,lastClose:101,lastHigh:103,lastLow:99,triggerPrice:100,zoneLow:100,zoneHigh:102,triggerRule:'close-above' as const};
  assert.equal(isConfirmedCloseTrigger(base),true);
  assert.equal(isConfirmedCloseTrigger({...base,lastClose:99.99}),false);
  assert.equal(isConfirmedCloseTrigger({...base,priorClose:100}),false);
  assert.equal(isConfirmedCloseTrigger({...base,lastClose:102.01}),false);
  assert.equal(isConfirmedCloseTrigger({...base,priorClose:100.5,lastClose:101.5}),false,'an earlier crossing must not remain active on later candles');
  assert.equal(isConfirmedCloseTrigger({...base,priorClose:101,lastLow:99,lastClose:101,triggerRule:'touch-then-close-above'}),true,'a retest may start with the prior candle already above the trigger');
  assert.equal(isConfirmedCloseTrigger({...base,priorClose:101,lastLow:100.5,lastClose:101,triggerRule:'touch-then-close-above'}),false,'a retest must actually touch the trigger');
});

test('confirmed short signal requires a close crossing the trigger inside the zone',()=>{
  const base={direction:'short' as const,priorClose:101,lastClose:99,lastHigh:101,lastLow:97,triggerPrice:100,zoneLow:98,zoneHigh:100,triggerRule:'close-below' as const};
  assert.equal(isConfirmedCloseTrigger(base),true);
  assert.equal(isConfirmedCloseTrigger({...base,lastClose:100.01}),false);
  assert.equal(isConfirmedCloseTrigger({...base,priorClose:100}),false);
  assert.equal(isConfirmedCloseTrigger({...base,lastClose:97.99}),false);
  assert.equal(isConfirmedCloseTrigger({...base,priorClose:99.5,lastClose:98.5}),false,'an earlier breakdown must not remain active on later candles');
  assert.equal(isConfirmedCloseTrigger({...base,priorClose:99,lastHigh:101,lastClose:99,triggerRule:'touch-then-close-below'}),true,'a short retest may start with the prior candle already below the trigger');
  assert.equal(isConfirmedCloseTrigger({...base,priorClose:99,lastHigh:99.5,lastClose:99,triggerRule:'touch-then-close-below'}),false,'a short retest must actually touch the trigger');
});

test('invalid, neutral and malformed zones never create a signal',()=>{
  const base={direction:'long' as const,priorClose:99,lastClose:101,lastHigh:103,lastLow:99,triggerPrice:100,zoneLow:100,zoneHigh:102,triggerRule:'close-above' as const};
  assert.equal(isConfirmedCloseTrigger({...base,direction:'neutral'}),false);
  assert.equal(isConfirmedCloseTrigger({...base,lastClose:Number.NaN}),false);
  assert.equal(isConfirmedCloseTrigger({...base,zoneLow:103,zoneHigh:102}),false);
  assert.equal(isConfirmedCloseTrigger({...base,triggerPrice:99}),false,'trigger must lie inside the allowed zone');
  assert.equal(isConfirmedCloseTrigger({...base,direction:'buy' as 'long'}),false,'unknown runtime directions are rejected');
  assert.equal(isConfirmedCloseTrigger({...base,lastClose:0}),false,'zero spot prices are invalid');
  assert.equal(isConfirmedCloseTrigger({...base,triggerPrice:-1}),false,'negative trigger prices are invalid');
});

test('forecast must be ready, structural, non-neutral and aligned across timeframes',()=>{
  const base={status:'ready',mode:'structure',direction:'long' as const,structureAsOf:123,assessment:{status:'aligned',currentDirection:'long',higherDirection:'long',higherAsOf:120,asOf:123}};
  assert.equal(isAlignedMonitorForecast(base),true);
  assert.equal(isAlignedMonitorForecast({...base,assessment:{...base.assessment,higherDirection:'short'}}),false);
  assert.equal(isAlignedMonitorForecast({...base,assessment:{...base.assessment,asOf:122}}),false);
  assert.equal(isAlignedMonitorForecast({...base,status:'waiting'}),false);
  assert.equal(isAlignedMonitorForecast({...base,direction:'neutral'}),false);
  assert.equal(isAlignedMonitorForecast({...base,assessment:{...base.assessment,higherAsOf:null}}),false);
  assert.equal(isAlignedMonitorForecast({...base,assessment:{...base.assessment,higherAsOf:Number.NaN}}),false,'a non-finite higher-timeframe timestamp is not evidence');
  assert.equal(isAlignedMonitorForecast({...base,assessment:{...base.assessment,higherAsOf:124}}),false,'a higher-timeframe snapshot cannot come from after the current snapshot');
  assert.equal(isAlignedMonitorForecast({...base,assessment:{...base.assessment,higherAsOf:0}}),false,'a zero timestamp is invalid');
});

test('notification identity survives venue failover but changes with direction, candle or setup',()=>{
  const base={symbol:'BTCUSDT',interval:'1h',source:'Binance',direction:'long',candleTime:100,setupId:'a'};
  const id=cryptoMonitorNotificationId(base);
  assert.equal(cryptoMonitorNotificationId(base),id);
  assert.equal(cryptoMonitorNotificationId({...base,source:'OKX'}),id,'same setup and candle must not alert again after venue failover');
  assert.notEqual(cryptoMonitorNotificationId({...base,direction:'short'}),id);
  assert.notEqual(cryptoMonitorNotificationId({...base,candleTime:200}),id);
  assert.notEqual(cryptoMonitorNotificationId({...base,setupId:'b'}),id);
  assert.notEqual(cryptoMonitorNotificationId({...base,symbol:'ETHUSDT'}),id);
  assert.notEqual(cryptoMonitorNotificationId({...base,interval:'4h'}),id);
});

test('monitor analysis excludes forming and unknown-close candles',()=>{
  const candles=[{time:1,close:10,closed:true},{time:2,close:11,closed:false},{time:3,close:12},{time:4,close:13,closed:true}];
  assert.deepEqual(onlyClosedMonitorCandles(candles),[candles[0],candles[3]]);
});

test('forming candles are excluded from the two-candle confirmation pair',()=>{
  const candles=[{time:1,close:10,closed:true},{time:2,close:11,closed:true},{time:3,close:99,closed:false}];
  assert.deepEqual(latestTwoClosedCandles(candles),[candles[0],candles[1]]);
  const forming: Array<{time:number;closed?:boolean}>=[{time:1,closed:false},{time:2,closed:false}];
  const unspecified: Array<{time:number}>=[{time:1},{time:2}];
  const mixed: Array<{time:number;closed?:boolean}>=[{time:1,closed:true},{time:2}];
  assert.equal(latestTwoClosedCandles(forming),null);
  assert.equal(latestTwoClosedCandles(unspecified),null);
  assert.equal(latestTwoClosedCandles(mixed),null);
});


test('automated alerts require two real structural targets, never ATR estimates',()=>{
  assert.equal(hasStructuralTargets([{price:110,estimated:false},{price:120,estimated:false}]),true);
  assert.equal(hasStructuralTargets([{price:110,estimated:false},{price:120,estimated:true}]),false);
  assert.equal(hasStructuralTargets([{price:110,estimated:true},{price:120,estimated:true}]),false);
  assert.equal(hasStructuralTargets([{price:110,estimated:false}]),false);
  assert.equal(hasStructuralTargets(null),false);
});

test('risk reward requires stop and both targets on the correct side of entry',()=>{
  assert.equal(monitorRiskReward({direction:'long',entry:100,stop:95,target1:110,target2:120}),2);
  assert.equal(monitorRiskReward({direction:'short',entry:100,stop:105,target1:90,target2:80}),2);
  assert.equal(monitorRiskReward({direction:'long',entry:100,stop:101,target1:110,target2:120}),null);
  assert.equal(monitorRiskReward({direction:'long',entry:100,stop:95,target1:99,target2:120}),null);
  assert.equal(monitorRiskReward({direction:'short',entry:100,stop:105,target1:90,target2:95}),null);
  assert.equal(monitorRiskReward({direction:'long',entry:100,stop:100,target1:110,target2:120}),null);
  assert.equal(monitorRiskReward({direction:'long',entry:100,stop:95,target1:Number.NaN,target2:120}),null);
  assert.equal(monitorRiskReward({direction:'long',entry:0,stop:-5,target1:10,target2:20}),null,'zero and negative spot prices are invalid');
  assert.equal(monitorRiskReward({direction:'short',entry:100,stop:105,target1:0,target2:-10}),null,'targets must be positive spot prices');
});


test('delivery failure does not mark a notification as sent',async()=>{
  const sent=new Set<string>();
  let persisted=false;
  await assert.rejects(()=>deliverMonitorNotification({
    id:'signal-1',sent,
    send:async()=>{throw new Error('push unavailable');},
    persist:async()=>{persisted=true;}
  }),/push unavailable/);
  assert.equal(sent.has('signal-1'),false);
  assert.equal(persisted,false);
});

test('successful delivery marks and persists immediately',async()=>{
  const sent=new Set<string>();
  const events:string[]=[];
  await deliverMonitorNotification({
    id:'signal-2',sent,
    send:async()=>{events.push('sent');},
    persist:async(ids)=>{events.push('persisted');assert.deepEqual(ids,['signal-2']);}
  });
  assert.deepEqual(events,['sent','persisted']);
  assert.equal(sent.has('signal-2'),true);
});

test('state persistence failure aborts and keeps the sent ID in memory for this run',async()=>{
  const sent=new Set<string>();
  let sends=0;
  await assert.rejects(()=>deliverMonitorNotification({
    id:'signal-persist-fail',sent,
    send:async()=>{sends++;},
    persist:async()=>{throw new Error('disk unavailable');}
  }),/disk unavailable/);
  assert.equal(sends,1);
  assert.equal(sent.has('signal-persist-fail'),true);
  await assert.rejects(()=>deliverMonitorNotification({
    id:'signal-persist-fail',sent,
    send:async()=>{sends++;},
    persist:async()=>{}
  }),/already sent/);
  assert.equal(sends,1,'must not retry in the same process after uncertain persistence');
});

test('a persisted notification cannot be delivered twice in the same run',async()=>{
  const sent=new Set<string>(['signal-3']);
  let sends=0;
  await assert.rejects(()=>deliverMonitorNotification({
    id:'signal-3',sent,send:async()=>{sends++;},persist:async()=>{}
  }),/already sent/);
  assert.equal(sends,0);
});


test('expired closed candles cannot trigger delayed phone alerts',()=>{
  const base={candleOpenTime:1000,nowMs:1000*1000+3_600_000+5*60_000,intervalMs:3_600_000,maxDelayMs:10*60_000};
  assert.equal(isRecentClosedCandle(base),true,'a candle closed five minutes ago is timely');
  assert.equal(isRecentClosedCandle({...base,nowMs:base.nowMs+6*60_000}),false,'a candle closed eleven minutes ago is expired');
  assert.equal(isRecentClosedCandle({...base,candleOpenTime:2000}),false,'future close timestamps are rejected');
  assert.equal(isRecentClosedCandle({...base,intervalMs:0}),false);
  assert.equal(isRecentClosedCandle({...base,candleOpenTime:Number.NaN}),false);
});

test('watch symbol configuration is normalized, deduplicated and safely bounded',()=>{
  assert.deepEqual(parseMonitorSymbols(' btcusdt,ETHUSDT,BTCUSDT, solusdt '),['BTCUSDT','ETHUSDT','SOLUSDT']);
  assert.equal(parseMonitorSymbols(undefined).length,5);
  assert.equal(parseMonitorSymbols(Array.from({length:12},(_,i)=>'COIN'+i+'USDT').join(',')).length,12);
  assert.throws(()=>parseMonitorSymbols(Array.from({length:13},(_,i)=>'COIN'+i+'USDT').join(',')),/最多允许配置12个/);
  assert.throws(()=>parseMonitorSymbols('BTCUSDT,\nTitle: injected'),/无效交易对/);
  assert.throws(()=>parseMonitorSymbols('BTCUSDT, BTC/USDT'),/无效交易对/);
  assert.throws(()=>parseMonitorSymbols('BTCUSDT,,ETHUSDT'),/空交易对/);
  assert.throws(()=>parseMonitorSymbols(',,, '),/空交易对/);
});

test('closed-candle alert window includes exactly ten minutes but rejects anything older',()=>{
  const closeMs=Date.parse('2026-12-16T08:00:00Z');
  const base={candleOpenTime:closeMs/1000-3_600,intervalMs:3_600_000,maxDelayMs:10*60_000};
  assert.equal(isRecentClosedCandle({...base,nowMs:closeMs+10*60_000}),true,'the exact ten-minute boundary remains eligible');
  assert.equal(isRecentClosedCandle({...base,nowMs:closeMs+10*60_000+1}),false,'one millisecond beyond the window is expired');
});
