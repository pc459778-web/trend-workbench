import test from 'node:test';
import assert from 'node:assert/strict';
import {scanShortTermCandidates,rankShortTermCandidates} from '../lib/short-term-candidate-scan.ts';
import type {Candle} from '../lib/market-types.ts';
import type {ShortTermEnergyResult} from '../lib/short-term-energy.ts';

function bars(count=80,trend=1):Candle[]{
  return Array.from({length:count},(_,i)=>{
    const close=100+i*trend*0.25;
    return {time:1_800_000_000+i*300,open:close-0.08,high:close+0.2,low:close-0.2,close,volume:i>count-6?180:100,closed:true};
  });
}
test('returns no candidate when the closed-bar sample is insufficient',()=>{
  assert.deepEqual(scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles:bars(29),higher:[]}),[]);
});
test('rejects duplicate timestamps instead of silently keeping one candle',()=>{
  const data=bars();
  data[data.length-1]={...data.at(-1)!,time:data.at(-2)!.time};
  assert.deepEqual(scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles:data,higher:[]}),[]);
});
test('rejects scans whose recent candle window contains a missing interval',()=>{
  const data=bars().filter((_,index)=>index!==60);
  assert.deepEqual(scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles:data,higher:[]}),[]);
});
test('ignores forming candles and malformed bars',()=>{
  const data=bars();data[data.length-1]={...data.at(-1)!,closed:false};
  const result=scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles:data,higher:[]});
  assert.ok(result.length>0);
  assert.ok(result.every(x=>x.asOf===data.at(-2)!.time));
  const invalid=bars();invalid[20]={...invalid[20],high:1};
  assert.deepEqual(scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles:invalid,higher:[]}),[]);
});
test('discovers an upward momentum candidate with explicit reduced coverage when flow is absent',()=>{
  const result=scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles:bars(),higher:[]});
  const signal=result.find(x=>x.family==='momentum-burst'&&x.side==='long');
  assert.ok(signal);
  assert.equal(signal.coveragePct,54);
  assert.ok(signal.score<100&&signal.score>0);
  assert.ok(signal.warnings.some(x=>x.includes('主动买卖流')));
  assert.equal(signal.status,'watch');
  assert.equal(signal.entryStatus,'observe');
  assert.ok(signal.riskReward>=2);
  assert.ok(signal.warnings.some(x=>x.includes('技术指标评分已纳入')));
  assert.ok(signal.warnings.some(x=>x.includes('未识别到当前及高周期上方多次确认的压力区域')));
});

test('uses confirmed higher-timeframe resistance when local resistance is unavailable',()=>{
  const higher:Candle[]=Array.from({length:60},(_,i)=>{
    let high=126,low=124;
    if([10,20,30,40].includes(i))low=120;
    if([15,25,35,45].includes(i))high=130;
    return {time:1_800_000_000+i*3600,open:125,high,low,close:125,volume:100,closed:true};
  });
  const result=scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles:bars(),higher:[{interval:'1h',candles:higher}]});
  const signal=result.find(x=>x.family==='momentum-burst'&&x.side==='long');
  assert.ok(signal);
  assert.equal(signal.entryStatus,'observe');
  assert.equal(signal.nearestResistance?.timeframe,'1h');
  assert.equal(signal.nearestResistance?.touches,4);
  assert.ok(signal.roomToOpposingZoneR!==null&&signal.roomToOpposingZoneR!>2);
});

test('reports neutral timeframe separately instead of treating it as direction confirmation',()=>{
  const result=scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles:bars(),higher:[
    {interval:'15m',candles:bars(80,0)},
    {interval:'1h',candles:bars(80,1)},
  ]});
  const signal=result.find(x=>x.family==='momentum-burst'&&x.side==='long');
  assert.ok(signal);
  assert.ok(signal.warnings.some(x=>x.includes('高周期15m方向尚未明确')));
});

test('does not mark a candidate ready with only one aligned higher timeframe',()=>{
  const result=scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles:bars(),higher:[
    {interval:'1h',candles:bars(80,1)},
  ]});
  const signal=result.find(x=>x.family==='momentum-burst'&&x.side==='long');
  assert.ok(signal);
  assert.equal(signal.entryStatus,'waiting');
  assert.ok(signal.warnings.some(x=>x.includes('至少需要两个已确认且同向的高周期方向')));
});

test('filters a candidate when a higher timeframe conflicts',()=>{
  const up=bars(80,1),down=bars(80,-1);
  const result=scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles:up,higher:[{interval:'1h',candles:down}]});
  const signal=result.find(x=>x.family==='momentum-burst'&&x.side==='long');
  assert.ok(signal);
  assert.equal(signal.status,'filtered');
  assert.ok(signal.warnings.some(x=>x.includes('高周期方向')));
});
test('includes validated active flow as a score dimension',()=>{
  const energy:ShortTermEnergyResult={status:'ready',direction:'up',score:80,coveragePct:100,scoreMeaning:'evidence_alignment_not_win_probability',sampleCount:30,latestCloseTime:1,priceChangePct:1,relativeVolume:2,takerImbalance:0.4,oiChangePct:null,oiAligned:false,evidence:[],warnings:[]};
  const result=scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles:bars(),higher:[],energy});
  const signal=result.find(x=>x.family==='momentum-burst'&&x.side==='long');
  assert.ok(signal);
  assert.equal(signal.coveragePct,69);
  assert.ok(signal.score>=0&&signal.score<=100);
  assert.ok(signal.score>signal.coveragePct);
});
test('does not create a candidate when recent volume is below its baseline',()=>{
  const data=bars().map((b,i)=>({...b,volume:i>=75?10:100}));
  assert.equal(scanShortTermCandidates({symbol:'BTCUSDT',interval:'15m',candles:data,higher:[]}).some(x=>x.family==='momentum-burst'),false);
});

test('adds aligned OI as a participation dimension and exposes funding context',()=>{
  const energy:ShortTermEnergyResult={status:'ready',direction:'up',score:90,coveragePct:100,scoreMeaning:'evidence_alignment_not_win_probability',sampleCount:30,latestCloseTime:1,priceChangePct:1,relativeVolume:2,takerImbalance:0.4,oiChangePct:2,oiAligned:true,evidence:[],warnings:[]};
  const result=scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles:bars(),higher:[],energy,fundingRate:0.0008});
  const signal=result.find(x=>x.family==='momentum-burst'&&x.side==='long');
  assert.ok(signal);
  assert.equal(signal.coveragePct,77);
  assert.equal(signal.oiChangePct,2);
  assert.equal(signal.takerImbalance,0.4);
  assert.equal(signal.fundingRate,0.0008);
  assert.ok(signal.warnings.some(x=>x.includes('资金费率偏正')));
});


test('candidate triage ranks fresh, covered watch observations first without calling the score a probability',()=>{
  const base=scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles:bars(),higher:[]}).find(x=>x.status==='watch')!;
  const fresh={...base,id:'fresh',symbol:'BTCUSDT',asOf:1_800_000_000,score:70,coveragePct:80};
  const strongerButStale={...base,id:'stale',symbol:'ETHUSDT',asOf:1_799_998_000,score:99,coveragePct:100};
  const filtered={...base,id:'filtered',symbol:'SOLUSDT',status:'filtered' as const,score:95,asOf:1_800_000_000};
  const ranked=rankShortTermCandidates([strongerButStale,filtered,fresh],1_800_000_000_000);
  assert.equal(ranked[0].id,'fresh');
  assert.equal(ranked[0].freshness,'fresh');
  assert.equal(ranked.find(item=>item.id==='stale')?.freshness,'stale');
  assert.ok(ranked.every(item=>Number.isFinite(item.priorityScore)));
  assert.ok(ranked[0].priorityScore<=100);
});

test('filters long candidates when validated short-term energy points down',()=>{
  const energy:ShortTermEnergyResult={status:'ready',direction:'down',score:35,coveragePct:100,scoreMeaning:'evidence_alignment_not_win_probability',sampleCount:30,latestCloseTime:1,priceChangePct:-1,relativeVolume:1.8,takerImbalance:0.3,oiChangePct:null,oiAligned:false,evidence:[],warnings:[]};
  const result=scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles:bars(),higher:[],energy});
  const signal=result.find(x=>x.family==='momentum-burst'&&x.side==='long');
  assert.ok(signal);
  assert.equal(signal.status,'filtered');
  assert.ok(signal.warnings.some(x=>x.includes('能量方向与候选方向相反')));
});

test('filters candidates during extreme five-candle energy moves',()=>{
  const energy:ShortTermEnergyResult={status:'ready',direction:'up',score:90,coveragePct:100,scoreMeaning:'evidence_alignment_not_win_probability',sampleCount:30,latestCloseTime:1,priceChangePct:9,relativeVolume:2,takerImbalance:0.4,oiChangePct:null,oiAligned:false,evidence:[],warnings:[]};
  const result=scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles:bars(),higher:[],energy});
  const signal=result.find(x=>x.family==='momentum-burst'&&x.side==='long');
  assert.ok(signal);
  assert.equal(signal.status,'filtered');
  assert.ok(signal.warnings.some(x=>x.includes('异常波动')));
});

test('filters candidates when the latest completed candle range is an ATR outlier',()=>{
  const data=bars();
  const last=data.at(-1)!;
  data[data.length-1]={...last,high:last.high+4,low:last.low-4};
  const result=scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles:data,higher:[]});
  assert.ok(result.length>0);
  assert.ok(result.every(signal=>signal.status==='filtered'));
  assert.ok(result.every(signal=>signal.warnings.some(x=>x.includes('ATR的3倍'))));
});

function readinessBars(count=80,step=300):Candle[]{
  return Array.from({length:count},(_,i)=>{
    const close=100+i*0.07+1.2*Math.sin(i*0.45+1.6);
    let high=close+0.3,low=close-0.3;
    if([15,25,35,45].includes(i))high=130;
    if([10,20,30,40].includes(i))low=90;
    return {time:1_800_000_000+i*step,open:close-0.05,high,low,close,volume:i>count-6?200:100,closed:true};
  });
}

test('short-term setup readiness is independent of the legacy forecast journal and coverage stays within 0–100',()=>{
  const energy:ShortTermEnergyResult={status:'ready',direction:'up',score:90,coveragePct:100,scoreMeaning:'evidence_alignment_not_win_probability',sampleCount:30,latestCloseTime:1,priceChangePct:1,relativeVolume:2,takerImbalance:0.4,oiChangePct:2,oiAligned:true,evidence:[],warnings:[]};
  const result=scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles:readinessBars(),higher:[
    {interval:'15m',candles:readinessBars(80,900)},
    {interval:'1h',candles:readinessBars(80,3600)},
  ],energy});
  const signal=result.find(item=>item.family==='momentum-burst'&&item.side==='long');
  assert.ok(signal);
  assert.equal(signal.entryStatus,'ready');
  assert.equal(signal.status,'watch');
  assert.equal(signal.coveragePct,100);
  assert.ok(signal.score>=75&&signal.score<=100);
  assert.ok(signal.warnings.some(warning=>warning.includes('实际入场仍须后续已收盘K线')));
});


test('filters candidates below the configured 2R minimum instead of lowering the strategy threshold',()=>{
  const result=scanShortTermCandidates({
    symbol:'BTCUSDT',interval:'5m',candles:bars(),higher:[],minRiskReward:2.01
  });
  const signal=result.find(x=>x.family==='momentum-burst'&&x.side==='long');
  assert.ok(signal);
  assert.equal(signal.status,'filtered');
  assert.ok(signal.riskReward<2.01);
  assert.ok(signal.warnings.some(x=>x.includes('最低要求')));
});


test('short candidates honor the same default 2R minimum as long candidates',()=>{
  const result=scanShortTermCandidates({symbol:'BTCUSDT',interval:'5m',candles:bars(80,-1),higher:[]});
  const signal=result.find(x=>x.family==='momentum-burst'&&x.side==='short');
  assert.ok(signal);
  assert.ok(signal.riskReward>=2);
  assert.equal(signal.status,'watch');
});
