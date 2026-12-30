import test from 'node:test';
import assert from 'node:assert/strict';
import type {Candle,Interval,MarketData} from '../lib/market-types';
import {equityFourHourWindows,equitySessionOn} from '../lib/equity-calendar.ts';
import {aggregateEquityFourHour,aggregateEquityHour} from '../lib/equity-four-hour.ts';
import {auditFourHourCoverage} from '../lib/four-hour-coverage.ts';
import {getFeedHealth} from '../lib/feed-health.ts';
import {latestHistoryGap} from '../lib/history-gaps.ts';
import {candleAvailableAt,eligibleHigherCandles} from '../lib/timeframe-context.ts';

const regular='2026-11-25',half='2026-12-24';
const epoch=(clock:string,date=regular)=>Date.parse(date+'T'+clock+':00+08:00')/1000;
function bar(time:number,i=0):Candle{
  return {time,open:10+i,high:12+i,low:9+i,close:11+i,volume:i+1,closed:true};
}
const slots=['09:30','10:00','10:30','11:00','11:30','13:00','13:30','14:00','14:30','15:00','15:30'];
const rows=(date=regular)=>slots.map((clock,i)=>bar(epoch(clock,date),i));
function marketData(candles:Candle[],interval:Interval,asOf:number):MarketData {
  return {instrument:{market:'hk',symbol:'00700',id:'hk:00700',name:'腾讯控股',currency:'HKD',exchange:'HKEX'},
    source:'Yahoo Finance',adjustment:'未请求复权',asOf:new Date(asOf*1000).toISOString(),candles,interval,
    warnings:[],availableIntervals:[interval],delayNotice:''};
}

test('Hong Kong sessions include lunch, exchange holidays and shortened sessions',()=>{
  assert.deepEqual(equityFourHourWindows('hk',regular),[{start:570,end:870},{start:870,end:960}]);
  assert.deepEqual(equitySessionOn('hk','2011-03-04').segments,[{start:600,end:750},{start:870,end:960}]);
  assert.deepEqual(equitySessionOn('hk','2011-03-07').segments,[{start:570,end:720},{start:810,end:960}]);
  for(const date of [half,'2026-02-16','2026-12-31','2027-02-05']){
    assert.deepEqual(equitySessionOn('hk',date).segments,[{start:570,end:720}]);
    assert.deepEqual(equityFourHourWindows('hk',date),[{start:570,end:720}]);
  }
  for(const date of ['2026-07-01','2026-12-25','2026-11-28'])assert.equal(equitySessionOn('hk',date).status,'closed');
  assert.equal(equitySessionOn('hk','2040-04-04').status,'unknown');
});

test('hour candles restart after lunch and 4h candles aggregate trading minutes from the same feed',()=>{
  const candles=rows(),options={market:'hk',timestamp:'start',now:epoch('16:25')} as const;
  const hourly=aggregateEquityHour(candles,options),four=aggregateEquityFourHour(candles,{...options,sourceInterval:'30m'});
  assert.deepEqual(hourly.candles.map(c=>c.time),['09:30','10:30','11:30','13:00','14:00','15:00'].map(t=>epoch(t)));
  assert.deepEqual(hourly.candles.map(c=>c.volume),[3,7,5,13,17,21]);
  assert.deepEqual(four.candles.map(c=>[c.time,c.open,c.high,c.low,c.close,c.volume,c.closed]),
    [[epoch('09:30'),10,19,9,18,36,true],[epoch('14:30'),18,22,17,21,30,true]]);
  const beforeAuctionDelay=aggregateEquityFourHour(candles,{...options,sourceInterval:'30m',now:epoch('16:24')});
  assert.equal(beforeAuctionDelay.candles.at(-1)?.closed,false);
  const gap=aggregateEquityFourHour(candles.filter(c=>c.time!==epoch('11:30')),{...options,sourceInterval:'30m'});
  assert.equal(gap.discardedBuckets,1);
  assert.deepEqual(gap.candles.map(c=>c.time),[epoch('14:30')]);
  assert.equal(aggregateEquityFourHour(hourly.candles,{...options,sourceInterval:'1h'}).candles.length,0);
  const halfDay=aggregateEquityFourHour(rows(half).slice(0,5),{...options,sourceInterval:'30m',now:epoch('12:25',half)});
  assert.equal(halfDay.candles.length,1);
  assert.equal(halfDay.candles[0].closed,true);
});

test('completed K lines become available at the scheduled Hong Kong close including half days and the last actual weekly/monthly session',()=>{
  const available=(time:string,interval:Interval,date=regular)=>candleAvailableAt({time:epoch(time,date)},'hk',interval,'东方财富');
  assert.equal(available('11:30','1h'),epoch('12:15'));
  assert.equal(available('12:30','30m'),Infinity);
  assert.equal(available('09:30','4h'),epoch('14:45'));
  assert.equal(available('14:30','4h'),epoch('16:25'));
  assert.equal(available('09:30','4h',half),epoch('12:25',half));
  assert.equal(available('09:30','1d',half),epoch('12:25',half));
  assert.equal(available('09:30','1d','2026-12-25'),Infinity);
  assert.equal(available('00:00','1w','2026-12-21'),epoch('12:25',half));
  assert.equal(available('00:00','1M','2026-12-01'),epoch('12:25','2026-12-31'));
  const daily=marketData([bar(epoch('09:30',half))],'1d',epoch('12:25',half));
  assert.deepEqual(eligibleHigherCandles(daily,epoch('12:24',half)),[]);
  assert.equal(eligibleHigherCandles(daily,epoch('12:25',half)).length,1);
});

test('Hong Kong feed health and coverage distinguish lunch, auctions, holidays and an actual missing slot',()=>{
  const health=(now:string,last:string,date=regular,interval:Interval='30m')=>{
    const asOf=epoch(now,date);
    return getFeedHealth(marketData([bar(epoch(last,date))],interval,asOf),{nowMs:asOf*1000});
  };
  assert.equal(health('12:05','11:30').label,'午间休市');
  assert.equal(health('13:05','11:30').label,'等待午后首根K线');
  assert.equal(health('13:05','11:30').allowSignals,false);
  assert.equal(health('13:16','11:30').state,'stale');
  assert.equal(health('16:08','15:30').allowSignals,false);
  assert.equal(health('12:05','11:30',half).label,'收市竞价时段');
  assert.equal(health('13:01','11:30',half).label,'今日已提前收市');
  assert.equal(health('10:00','09:30','2026-12-25').label,'今日休市');
  assert.equal(health('14:29','09:30',regular,'4h').allowSignals,true);
  const data=marketData(rows(),'30m',epoch('16:25'));
  assert.equal(latestHistoryGap(data),undefined);
  assert.equal(latestHistoryGap({...data,candles:data.candles.filter(c=>c.time!==epoch('13:30'))})?.after,epoch('13:00'));
  const morning=[bar(epoch('09:30'))];
  assert.equal(auditFourHourCoverage('hk',morning,epoch('16:24'))!.gaps.length,0);
  assert.deepEqual(auditFourHourCoverage('hk',morning,epoch('16:25'))!.gaps.map(g=>g.start),[870]);
});
