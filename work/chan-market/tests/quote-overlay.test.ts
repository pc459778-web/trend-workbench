import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceQuoteSequence,displayQuoteSequence,quotePeriodBounds,selectQuoteOverlay} from '../lib/quote-overlay.ts';
import type {QuoteSequence,SourceQuote} from '../lib/quote-overlay.ts';
import type {Candle,Interval,MarketData} from '../lib/market-types.ts';

const epoch=(iso:string)=>Date.parse(iso)/1000;
const cn=epoch('2026-03-03T10:12:13+08:00');
const us=epoch('2026-11-27T12:55:13-05:00');
const oil=epoch('2026-11-17T17:32:13-06:00');
const prices={open:11,high:15,low:10,close:13,volume:200};
const prior={open:11,high:14,low:11,close:12,volume:170,closed:false};

function snapshot(market:Exclude<SourceQuote['market'],'cnf'|'hkf'>, interval:Interval, candles:Candle[]=[]):MarketData {
  const symbol={cn:'600519.SH',us:'NVDA',hk:'00700.HK',commodity:'CL=F',usf:'ES=F'}[market];
  return {
    instrument:{market,symbol,id:market+':'+symbol,name:symbol,exchange:market,currency:market==='cn'?'CNY':market==='hk'?'HKD':'USD'},
    interval,candles,asOf:'',delayNotice:'',availableIntervals:[interval],warnings:[],
    source:{hk:'Yahoo Finance',cn:'东方财富 网页行情 · push2his.eastmoney.com',us:'Yahoo Finance 网页行情 · query1.finance.yahoo.com',commodity:'Yahoo Finance 期货行情 · query2.finance.yahoo.com',usf:'Yahoo Finance 期货行情 · query1.finance.yahoo.com'}[market],
    adjustment:'来源原始OHLC',
  };
}
function quote(data:MarketData,time:number,provider:string):SourceQuote {
  const market=data.instrument.market;
  if(market==='crypto'||market==='cnf'||market==='hkf'||market==='perp') throw new Error('unsupported fixture');
  const bounds=quotePeriodBounds(market,data.interval,time);
  if(!bounds)throw new Error('test fixture outside of session');
  return {
    market,symbol:data.instrument.symbol,currency:data.instrument.currency,venue:{cn:'XSHG',us:'US',hk:'XHKG',commodity:'NYMEX',usf:'CME'}[market],
    provider,price:prices.close,time,bar:{...prices,...bounds,interval:data.interval},
  };
}

test('bounds use the trading venue session including Shanghai lunch, US early close/DST and the overnight futures trade date',()=>{
  const bounds=(a:string,b:string)=>({start:epoch(a),end:epoch(b)});
  assert.deepEqual(quotePeriodBounds('cn','4h',cn),bounds('2026-03-03T09:30+08:00','2026-03-03T15:00+08:00'));
  assert.deepEqual(quotePeriodBounds('cn','1h',epoch('2026-03-03T13:55+08:00')),bounds('2026-03-03T13:00+08:00','2026-03-03T14:00+08:00'));
  assert.equal(quotePeriodBounds('cn','4h',epoch('2026-03-03T11:45+08:00')),null);
  assert.deepEqual(quotePeriodBounds('us','4h',us),bounds('2026-11-27T09:30-05:00','2026-11-27T13:00-05:00'));
  assert.equal(quotePeriodBounds('us','4h',epoch('2026-11-27T13:10-05:00')),null);
  assert.deepEqual(quotePeriodBounds('us','1w',us),bounds('2026-11-23T09:30-05:00','2026-11-27T13:00-05:00'));
  assert.deepEqual(quotePeriodBounds('us','1h',epoch('2026-07-20T09:40-04:00')),bounds('2026-07-20T09:30-04:00','2026-07-20T10:30-04:00'));
  assert.deepEqual(quotePeriodBounds('commodity','1d',oil),bounds('2026-11-17T17:00-06:00','2026-11-18T16:00-06:00'));
  assert.equal(quotePeriodBounds('commodity','1w',epoch('2026-11-20T17:30-06:00')),null);
  assert.equal(quotePeriodBounds('commodity','5m',epoch('2026-11-17T16:25-06:00')),null);
});

test('US index futures overlays require the chart and feed to identify the same quarterly contract',()=>{
  const data=snapshot('usf','1m'),q={...quote(data,oil,'barchart'),contract:'ESZ26'};
  assert.equal(selectQuoteOverlay(data,q,oil*1000),null);
  data.instrument.contract='ESZ26';
  assert.equal(selectQuoteOverlay(data,q,oil*1000)?.price,q.price);
  assert.equal(selectQuoteOverlay(data,{...q,contract:'NQZ26'},oil*1000),null);
  assert.equal(selectQuoteOverlay(data,{...q,venue:'NYMEX'},oil*1000),null);
});

test('verified Hong Kong counter observations update the price without altering another feed’s candles',()=>{
  const data=snapshot('hk','1h'),input=quote(data,cn,'tencent');
  const overlay=selectQuoteOverlay(data,{...input,quality:'realtime'},cn*1000);
  assert.deepEqual(overlay,{time:cn,venue:'XHKG',price:prices.close,quality:'observed'});
  for(const change of [{symbol:'80700.HK'}, {currency:'CNY'}, {venue:'XSHG'}]){
    assert.equal(selectQuoteOverlay(data,{...input,...change},cn*1000),null);
  }
});

test('A-share session OHLC in shares can refresh compatible daily or 4h charts; never extrapolate it into another timeframe',()=>{
  for(const interval of ['4h','1d','1h','1w','1M'] as const){
    const data=snapshot('cn',interval), q=quote(data,cn,'tencent');
    q.bar=undefined;
    q.sessionBar=prices;
    data.candles=[{...prior,time:quotePeriodBounds('cn',interval,cn)!.start}];
    const original=structuredClone(data),result=selectQuoteOverlay(data,q,cn*1000)!;
    assert.equal(!!result.candle,interval==='4h'||interval==='1d');
    assert.equal(!!result.nativeCandle,interval==='4h'||interval==='1d');
    assert.deepEqual(data,original);
    assert.equal(result.quality,'observed');
  }
});

test('matched end-stamped intraday chart requires the complete source bar, identical basis and monotone OHLC and share count',()=>{
  const data=snapshot('cn','5m'),q=quote(data,cn,'tencent');
  const bar=q.bar!;
  data.candles=[{...prior,time:bar.end}];
  bar.provider='eastmoney';
  const read=()=>selectQuoteOverlay(data,q,cn*1000)!;
  assert.equal(read().candle?.time,bar.end);
  assert.equal(read().nativeCandle?.time,bar.start);
  data.source='腾讯证券 K线（独立备用） · ifzq.gtimg.cn';
  data.adjustment='来源分钟OHLC（复权口径未独立核验）；成交量单位：股';
  assert.equal(read().candle,undefined);
  bar.provider='tencent';
  bar.priceBasis='tencent-minute-native';
  assert.equal(read().candle?.time,bar.end);
  for(const change of [{open:12},{high:16},{low:9},{volume:201},{volume:200},{closed:true}]){
    data.candles=[{...prior,...change,time:bar.end}];
    assert.equal(read().candle,undefined);
    assert.ok(read().nativeCandle);
  }
});

test('US same-source raw minute OHLC can update or append an adjacent candle; IEX and adjusted history remain independent',()=>{
  const data=snapshot('us','5m'), q=quote(data,us,'yahoo'), bar=q.bar!;
  const read=()=>selectQuoteOverlay(data,q,us*1000)!;
  data.candles=[{...prior,time:bar.start}];
  assert.deepEqual(read().candle,{...prices,time:bar.start,closed:false});
  data.candles=[{...prior,time:bar.start-300,closed:true}];
  assert.equal(read().candle?.time,bar.start);
  data.candles=[{...prior,time:bar.start-600,closed:true}];
  assert.equal(read().candle,undefined);
  data.candles=[{...prior,time:bar.start}];
  data.adjustment='按调整后收盘价等比例调整OHLC';
  assert.equal(read().candle,undefined);
  data.adjustment='来源原始OHLC';
  q.provider='alpaca';
  q.quality='realtime';
  assert.equal(read().candle,undefined);
  assert.equal(read().quality,'realtime');
  assert.equal(read().nativeCandle?.close,prices.close);
});

test('futures identity, signed WTI, vendor separation and current contract verification',()=>{
  const data=snapshot('commodity','15m'),q=quote(data,oil,'barchart'),bar=q.bar!;
  data.instrument.contract='CLF27';
  q.contract='CLF27';
  data.candles=[{...prior,time:bar.start}];
  const read=()=>selectQuoteOverlay(data,q,oil*1000);
  assert.equal(read()?.nativeCandle?.open,prices.open);
  assert.equal(read()?.candle,undefined);
  q.provider='yahoo';
  assert.equal(read()?.candle?.close,13);
  q.contract='CLZ26'; assert.equal(read(),null);
  q.contract='GCZ26'; assert.equal(read(),null);
  q.contract='CLF27';
  q.price=-1;
  q.bar={...bar,open:-2,high:0,low:-3,close:-1};
  assert.equal(read()?.nativeCandle?.low,-3);
});

test('no displayed bar for previous bucket, wrong duration, sparse quote, zero-volume or inconsistent OHLC snapshots',()=>{
  const data=snapshot('us','1m'), q=quote(data,us,'yahoo'), bar=q.bar!;
  for(const change of [{start:bar.start-60},{end:bar.end+60},{volume:0},{volume:-1},{open:20},{low:14},{close:14}]){
    const result=selectQuoteOverlay(data,{...q,bar:{...bar,...change}},us*1000)!;
    assert.deepEqual(result,{price:prices.close,time:us,venue:'US',quality:'observed'});
  }
  const next=selectQuoteOverlay(data,q,bar.end*1000)!;
  assert.equal(next.price,prices.close);
  assert.equal(next.nativeCandle,undefined);
});

test('reject wrong instrument, market, currency, venue, stale or future timestamps, and a clock that has entered recess',()=>{
  const data=snapshot('cn','5m'),q=quote(data,cn,'eastmoney');
  for(const change of [{price:NaN},{price:-1},{time:cn+10},{time:cn-61},{time:cn*1000},
    {market:'us'},{symbol:'600519.SZ'},{currency:'USD'},{venue:'XSHE'}]){
    assert.equal(selectQuoteOverlay(data,{...q,...change},cn*1000),null);
  }
  const lunch=epoch('2026-03-03T11:30:05+08:00');
  assert.equal(selectQuoteOverlay(data,{...q,time:lunch-10},lunch*1000),null);
  const beijing=snapshot('cn','1m');
  beijing.instrument={...beijing.instrument,symbol:'920599.BJ',id:'cn:920599.BJ'};
  assert.ok(selectQuoteOverlay(beijing,{...quote(beijing,cn,'tencent'),venue:'BJSE'},cn*1000));
});

test('A-share chart crosses scheduled lunch, the overnight session and a weekend but never a missing traded bar',()=>{
  const examples=[
    ['5m','2026-11-20T11:30','2026-11-20T13:01',true],
    ['5m','2026-11-20T11:25','2026-11-20T13:01',false],
    ['5m','2026-11-20T11:30','2026-11-20T13:06',false],
    ['5m','2026-11-19T15:00','2026-11-20T09:32',true],
    ['5m','2026-11-20T15:00','2026-11-23T09:32',true],
    ['5m','2026-11-19T15:00','2026-11-23T09:32',false],
    ['4h','2026-11-20T09:30','2026-11-23T09:32',true],
    ['1d','2026-11-20T09:30','2026-11-23T09:32',true],
    ['1d','2026-11-19T09:30','2026-11-23T09:32',false],
  ] as const;
  for(const [interval,priorStamp,sourceTime,expected] of examples){
    const t=epoch(sourceTime+'+08:00');
    const data=snapshot('cn',interval,[{...prior,time:epoch(priorStamp+'+08:00'),closed:true}]);
    const q=quote(data,t,'eastmoney');
    assert.equal(!!selectQuoteOverlay(data,q,t*1000)?.candle,expected,interval+' '+priorStamp+' '+sourceTime);
    data.candles[0].closed=false;
    assert.equal(selectQuoteOverlay(data,q,t*1000)?.candle,undefined);
  }
});

test('US adjacent session uses the actual previous close and the next opening across a DST change',()=>{
  const t=epoch('2026-11-02T09:32:00-05:00');
  const data=snapshot('us','5m',[{...prior,time:epoch('2026-10-30T15:55:00-04:00'),closed:true}]);
  const q=quote(data,t,'yahoo');
  assert.ok(selectQuoteOverlay(data,q,t*1000)?.candle);
  data.candles[0].time-=300;
  assert.equal(selectQuoteOverlay(data,q,t*1000)?.candle,undefined);
});

function quotePolls(){
  const base=epoch('2026-11-20T10:01:00+08:00');
  const data=snapshot('cn','5m');
  const initial=quote(data,base,'eastmoney');
  data.candles=[{open:100,high:101,low:99,close:100,volume:100,time:initial.bar!.end,closed:false}];
  let sequence:QuoteSequence|null=null;
  function poll(second:number,fields:Partial<Candle>|null,received=second,provider='eastmoney'){
    const q=quote(data,base+second,provider);
    if(fields){
      q.bar={...q.bar!,open:100,high:103,low:98,close:102,volume:200,...fields,provider};
      q.price=q.bar.close;
    }else{q.bar=undefined;q.price=105;}
    const now=(base+received)*1000;
    const updated=advanceQuoteSequence(data,sequence,q,now);
    sequence=updated.sequence;
    return {...displayQuoteSequence(data,sequence,now),reconcile:updated.reconcile};
  }
  return {poll,data};
}

test('late or regressing polls cannot overwrite the displayed high, low, close or cumulative volume',()=>{
  const {poll}=quotePolls();
  assert.equal(poll(1,{}).candle?.volume,200);
  const regression={high:102,low:99,close:101,volume:140};
  const first=poll(6,regression);
  assert.equal(first.reconcile,true);
  assert.deepEqual([first.quote?.price,first.candle?.high,first.candle?.low,first.candle?.volume],[102,103,98,200]);
  assert.equal(poll(3,{high:105,volume:250},7).candle?.volume,200);
  // Replaying the same correction inside the server's three-second cache cannot confirm it.
  assert.equal(poll(6,regression,8).candle?.volume,200);
  const resumed=poll(10,{high:104,volume:215});
  assert.equal(resumed.reconcile,false);
  assert.equal(resumed.candle?.volume,215);
  assert.equal(poll(9,{high:106,volume:250},11).candle?.volume,215);
  assert.equal(poll(12,{high:104,volume:215,close:103}).reconcile,true);
});

test('only an independent matching-feed cumulative read can confirm an ongoing correction',()=>{
  const {poll}=quotePolls();
  poll(1,{});
  const correction={high:102,low:99,close:101,volume:140};
  assert.ok(poll(5,correction).reconcile);
  // Same venue but a different provider has a different tape; its OHLCV cannot confirm the first correction.
  const other=poll(11,correction,11,'tencent');
  assert.equal(other.candle?.volume,200);
  assert.equal(other.quote?.candle,undefined);
  assert.equal(other.quote?.nativeCandle?.volume,140);
  assert.equal(poll(10,{high:106,volume:270},12).candle?.volume,200);
  assert.equal(poll(17,correction).candle?.volume,200);
  const verified=poll(22,{...correction,volume:146});
  assert.deepEqual([verified.quote?.price,verified.candle?.high,verified.candle?.low,verified.candle?.volume],[101,102,99,146]);
});

test('price-only, ended intervals and authoritative closed REST candles cannot resurrect a stale chart overlay',()=>{
  const {poll,data}=quotePolls();
  poll(1,{});
  const priceOnly=poll(5,null);
  assert.equal(priceOnly.quote?.price,105);
  assert.equal(priceOnly.quote?.candle,undefined);
  assert.equal(priceOnly.candle?.volume,200);
  assert.equal(poll(8,{high:102,low:99,close:101,volume:140}).candle?.volume,200);
  data.candles[0].closed=true;
  assert.equal(poll(10,null).candle,undefined);
  const afterBoundary=poll(245,null);
  assert.equal(afterBoundary.quote?.price,105);
  assert.equal(afterBoundary.candle,undefined);
});

test('Chinese futures use the same continuous contract OHLCV and native timestamp for every target interval',()=>{
  const time=epoch('2026-11-17T21:32:13+08:00');
  for(const interval of ['1m','5m','15m','30m','1h','4h','1d','1w','1M'] as const){
    const data:MarketData={...snapshot('cn',interval),
      instrument:{market:'cnf',symbol:'CU0',id:'cnf:CU0',name:'沪铜',exchange:'SHFE',currency:'CNY'},
      source:'新浪期货 · 内地连续合约',adjustment:'来源连续合约 OHLC；换月衔接口径未核验'};
    const bounds=quotePeriodBounds('cnf',interval,time,'CU0')!;
    const bid:SourceQuote={market:'cnf',symbol:'CU0',currency:'CNY',provider:'sina-futures',venue:'SHFE',time,price:13,
      bar:{...prices,interval,start:bounds.start,end:bounds.end,provider:'sina-futures',priceBasis:'sina-continuous-native'}};
    assert.ok(Number.isFinite(bounds.stamp));
    data.candles=[{...prior,time:bounds.stamp!}];
    const result=selectQuoteOverlay(data,bid,time*1000);
    assert.deepEqual(result?.candle,{...prices,time:bounds.stamp,closed:false},interval);
    assert.equal(result?.nativeCandle?.time,bounds.start,interval);
    assert.equal(result?.quality,'observed');
    const original=structuredClone(data);
    for(const fields of [{venue:'DCE'},{symbol:'CU2612'},{contract:'CU2612'}]){
      assert.equal(selectQuoteOverlay(data,{...bid,...fields},time*1000),null);
    }
    for(const fields of [{priceBasis:'other'},{provider:'other'},{close:12},{volume:2.4}]){
      assert.equal(selectQuoteOverlay(data,{...bid,bar:{...bid.bar,...fields}},time*1000)?.nativeCandle,undefined);
    }
    assert.deepEqual(data,original);
    data.candles[0].closed=true;
    const state=advanceQuoteSequence(data,null,bid,time*1000);
    assert.equal(displayQuoteSequence(data,state.sequence,time*1000).detachedCandle,undefined);
    assert.equal(displayQuoteSequence(data,state.sequence,time*1000).candle,undefined);
  }
  assert.equal(quotePeriodBounds('cnf','1h',epoch('2026-11-17T10:20+08:00'),'CU0'),null);
  const day=quotePeriodBounds('cnf','1d',time,'CU0')!;
  assert.equal(day.stamp,epoch('2026-11-18T00:00+08:00'));
});

test('an independently verified current futures bar survives delayed history and price-only polls, then rejoins the chart',()=>{
  const data=snapshot('usf','1m'),time=oil;
  const q={...quote(data,time,'barchart'),contract:'ESZ26',quality:'realtime' as const};
  data.instrument.contract=q.contract;
  const stamp=q.bar!.start;
  data.candles=[{...prior,closed:true,time:stamp-600}];
  const original=structuredClone(data);
  const first=advanceQuoteSequence(data,null,q,time*1000);
  assert.ok(first.reconcile);
  const independent=displayQuoteSequence(data,first.sequence,time*1000);
  assert.equal(independent.candle,undefined);
  assert.deepEqual(independent.detachedCandle,{...prices,time:stamp,closed:false});
  assert.equal(independent.detachedAt,time);
  assert.deepEqual(data,original);
  const priceOnly=advanceQuoteSequence(data,first.sequence,{...q,time:time+5,price:14,bar:undefined},(time+5)*1000);
  const interim=displayQuoteSequence(data,priceOnly.sequence,(time+5)*1000);
  assert.equal(interim.quote?.price,14);
  assert.equal(interim.detachedCandle?.close,13);
  assert.equal(interim.detachedAt,time);
  assert.equal(displayQuoteSequence(data,priceOnly.sequence,(stamp+60)*1000).detachedCandle,undefined);
  data.candles=[{...prior,closed:true,time:stamp-60}];
  assert.deepEqual(displayQuoteSequence(data,first.sequence,time*1000).candle,{...prices,time:stamp,closed:false});
  assert.equal(displayQuoteSequence(data,first.sequence,time*1000).detachedCandle,undefined);
  data.candles=[{...prior,closed:true,time:stamp}];
  assert.equal(displayQuoteSequence(data,first.sequence,time*1000).candle,undefined);
  assert.equal(displayQuoteSequence(data,first.sequence,time*1000).detachedCandle,undefined);
  assert.deepEqual(advanceQuoteSequence(data,first.sequence,{...q,contract:'ESH27'},time*1000),{sequence:null,reconcile:true});
  assert.equal(advanceQuoteSequence(data,first.sequence,{...q,venue:'COMEX',contract:'ESH27'},time*1000).sequence,first.sequence);
});

test('current raw futures trade bars can refresh all intraday and daily charts; named contract weeks and months remain independent',()=>{
  for(const interval of ['1m','5m','15m','30m','1h','4h','1d','1w','1M'] as const){
    const data=snapshot('usf',interval),q={...quote(data,oil,'barchart'),quality:'realtime' as const,contract:'ESZ26'};
    data.instrument.contract=q.contract;
    data.candles=[{...prior,time:q.bar!.start}];
    const state=advanceQuoteSequence(data,null,q,oil*1000);
    const overlay=displayQuoteSequence(data,state.sequence,oil*1000);
    const independent=interval==='1w'||interval==='1M';
    assert.equal(!!overlay.candle,!independent,interval);
    assert.equal(!!overlay.detachedCandle,independent,interval);
    assert.equal(overlay.quote?.quality,'realtime');
  }
});

test('independent native futures samples have separate bar and trade clocks, including across a minute boundary',()=>{
  for(const market of ['cnf','usf'] as const){
    const data=market==='usf'?snapshot('usf','1m'):{...snapshot('cn','1m'),
      instrument:{id:'cnf:AU0',market,symbol:'AU0',currency:'CNY',exchange:'SHFE',name:'沪金'},
      source:'新浪期货 · 内地连续合约',adjustment:'来源连续合约 OHLC；换月衔接口径未核验'};
    if(market==='usf')data.instrument.contract='ESZ26';
    const now=market==='cnf'?epoch('2026-11-17T21:32:02+08:00'):epoch('2026-11-17T17:32:02-06:00');
    const bounds=quotePeriodBounds(market,'1m',now,data.instrument.symbol)!;
    const provider=market==='cnf'?'sina-futures':'barchart';
    const bar={...prices,interval:'1m' as const,...bounds,observedAt:now,provider,
      priceBasis:market==='cnf'?'sina-continuous-native':'barchart-contract-native'};
    const input:SourceQuote={market,symbol:data.instrument.symbol,currency:data.instrument.currency,
      venue:market==='usf'?'CME':'SHFE',provider,quality:market==='usf'?'realtime':'observed',price:19,time:now-3,bar,
      ...(data.instrument.contract&&{contract:data.instrument.contract})};
    data.candles=[{...prior,time:bounds.stamp??bounds.start}];
    const initial=advanceQuoteSequence(data,null,input,now*1000).sequence;
    const first=displayQuoteSequence(data,initial,now*1000);
    assert.deepEqual([first.candle?.close,first.quote?.price,first.quote?.time,first.candleObservedAt],[13,19,now-3,now]);
    const newTrade=advanceQuoteSequence(data,initial,{...input,time:now+2,price:20,bar:undefined},(now+2)*1000).sequence;
    const earlierTrade={...input,time:now-4,price:18,bar:{...bar,observedAt:now+3,volume:215,close:14}};
    const laterBar=advanceQuoteSequence(data,newTrade,earlierTrade,(now+3)*1000).sequence;
    const mixed=displayQuoteSequence(data,laterBar,(now+3)*1000);
    assert.deepEqual([mixed.candle?.close,mixed.quote?.price,mixed.quote?.time,mixed.candleObservedAt],[14,20,now+2,now+3]);
    const olderBar=advanceQuoteSequence(data,laterBar,{...input,time:now+5,price:21},(now+5)*1000).sequence;
    const rebounded=displayQuoteSequence(data,olderBar,(now+5)*1000);
    assert.deepEqual([rebounded.candle?.close,rebounded.quote?.price,rebounded.candleObservedAt],[14,21,now+3]);
    for(const fields of [{observedAt:now-61},{observedAt:now+20},{start:bar.start-60},{provider:'another'},
      {observedAt:undefined},{priceBasis:'unverified'}]){
      assert.equal(selectQuoteOverlay(data,{...input,bar:{...bar,...fields}},now*1000)?.nativeCandle,undefined);
    }
    data.candles[0]={...prior,time:(bounds.stamp??bounds.start)-600,closed:true};
    const detached=displayQuoteSequence(data,laterBar,(now+3)*1000);
    assert.deepEqual([detached.detachedCandle?.close,detached.detachedAt,detached.candleObservedAt],[14,undefined,now+3]);
  }
});
