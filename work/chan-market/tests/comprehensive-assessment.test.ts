import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../lib/chan.ts';
import { buildComprehensiveAssessment } from '../lib/comprehensive-assessment.ts';
import { candleAvailableAt } from '../lib/timeframe-context.ts';
import type { Analysis, Candle } from '../lib/market-types';

const candles = (n:number):Candle[] => Array.from({length:n},(_,i)=>{
  const close=100+i*0.2+Math.sin(i/5)*2;
  return {time:1700000000+i*3600,open:close-0.2,close,low:close-1,high:close+1,volume:1000+i,closed:true};
});
const prepared = (bars:Candle[]):Analysis => {
  const result=analyze(bars);
  result.input={market:'crypto',interval:'1h',count:bars.length,firstTime:bars[0]?.time??null,lastBar:bars.at(-1)??null};
  result.bias.long=90;result.bias.short=10;
  result.scenarios=[{side:'long',title:'up',trigger:'break',invalidation:'跌破已确认结构低点',target:'前高',points:[]}];
  const cutoff=candleAvailableAt(bars.at(-1)!,'crypto','1h');
  result.confluence={
    advisory:true,asOf:cutoff,
    input:{market:'crypto',interval:'1h',symbol:'BTCUSDT',source:'Binance',adjustment:'unadjusted',count:bars.length,firstTime:bars[0]?.time??null,lastBar:bars.at(-1)??null},
    macd:{status:'ready',direction:'long',momentum:'strengthening',dif:1,dea:0.5,hist:0.5,samples:30},
    volume:{status:'ready',ratio:1.8,participation:'expanded',priceDirection:'long',samples:30,benchmark:'rolling-bars',reason:'ready'},
    higher:{interval:'4h',status:'ready',direction:'short',bars:40,asOf:cutoff-1},
    long:{status:'mixed',evidence:[]},short:{status:'opposed',evidence:[]},
  };
  return result;
};

test('refuses to score without enough closed candles or analysis',()=>{
  const bars=candles(34);
  assert.equal(buildComprehensiveAssessment({analysis:null,candles:bars,market:'crypto',interval:'1h'}).decision,'INSUFFICIENT_DATA');
  assert.equal(buildComprehensiveAssessment({analysis:analyze(bars),candles:bars,market:'crypto',interval:'1h'}).bullScore,null);
});

test('replay cutoff rejects any future completed candle, even if it is not the final item',()=>{
  const bars=candles(80), analysis=prepared(bars);
  const shuffled=[...bars.slice(0,40),{...bars[70]},...bars.slice(40,70)];
  const result=buildComprehensiveAssessment({analysis,candles:shuffled,market:'crypto',interval:'1h',asOf:bars[69].time});
  assert.equal(result.decision,'INSUFFICIENT_DATA');
  assert.match(result.note,/回放时间边界/);
});

test('mismatched analysis snapshot is not combined with another candle snapshot',()=>{
  const bars=candles(80), analysis=prepared(bars);
  const changed=bars.map(x=>({...x}));
  changed[79]={...changed[79],close:changed[79].close+1};
  const result=buildComprehensiveAssessment({analysis,candles:changed,market:'crypto',interval:'1h'});
  assert.equal(result.decision,'INSUFFICIENT_DATA');
  assert.match(result.note,/暂不合并评分/);
});

test('higher timeframe conflict raises risk and invalidation is exposed',()=>{
  const bars=candles(100), analysis=prepared(bars);
  const result=buildComprehensiveAssessment({analysis,candles:bars,market:'crypto',interval:'1h'});
  assert.equal(result.decision,'WAIT');
  assert.equal(result.risk,'HIGH');
  assert.ok(result.riskReasons.some(x=>x.includes('高周期方向冲突')));
  assert.ok(result.invalidations.some(x=>x.side==='long'&&x.condition==='跌破已确认结构低点'));
});

test('scores are explicitly evidence strength, never a probability or win rate',()=>{
  const bars=candles(100), result=buildComprehensiveAssessment({analysis:prepared(bars),candles:bars,market:'crypto',interval:'1h'});
  assert.ok(result.bullScore!==null&&result.bearScore!==null);
  assert.match(result.note,/不代表未来涨跌概率或胜率/);
});

test('rejects higher-timeframe evidence that becomes available after the primary cutoff',()=>{
  const bars=candles(100), analysis=prepared(bars);
  analysis.confluence!.higher.asOf=analysis.confluence!.asOf+1;
  const result=buildComprehensiveAssessment({analysis,candles:bars,market:'crypto',interval:'1h'});
  assert.equal(result.decision,'INSUFFICIENT_DATA');
  assert.match(result.note,/高周期证据时间晚于当前评估截面/);
});

test('rejects a ready higher-timeframe result from the wrong interval',()=>{
  const bars=candles(100), analysis=prepared(bars);
  analysis.confluence!.higher.interval='1d';
  const result=buildComprehensiveAssessment({analysis,candles:bars,market:'crypto',interval:'1h'});
  assert.equal(result.decision,'INSUFFICIENT_DATA');
  assert.match(result.note,/高周期证据时间晚于当前评估截面/);
});

test('rejects confluence derived from another primary cutoff',()=>{
  const bars=candles(100), analysis=prepared(bars);
  analysis.confluence!.asOf-=3600;
  const result=buildComprehensiveAssessment({analysis,candles:bars,market:'crypto',interval:'1h'});
  assert.equal(result.decision,'INSUFFICIENT_DATA');
  assert.match(result.note,/主行情时间截面不匹配/);
});

test('live quote crossing a numeric invalidation is a warning, not automatic structural invalidation',()=>{
  const bars=candles(100), analysis=prepared(bars);
  analysis.tradeSetups=[{id:'live-check',side:'long',label:'watch',kind:'buy-watch',status:'conditional',
    price:110,invalidationPrice:105,trigger:'break',invalidation:'跌破结构低点',basis:'confirmed structure',
    anchor:{index:90,time:bars[90].time,price:106},offset:1}];
  const crossed=buildComprehensiveAssessment({analysis,candles:bars,market:'crypto',interval:'1h',observedPrice:104.5});
  const level=crossed.invalidations.find(x=>x.source==='buy-watch');
  assert.equal(level?.quoteStatus,'crossed');
  assert.equal(level?.price,105);
  assert.match(level?.condition??'',/结构低点/);
  const recovered=buildComprehensiveAssessment({analysis,candles:bars,market:'crypto',interval:'1h',observedPrice:106});
  assert.equal(recovered.invalidations.find(x=>x.source==='buy-watch')?.quoteStatus,'not-crossed');
});

test('historical replay has no live quote status even if an observed price is supplied',()=>{
  const bars=candles(100), analysis=prepared(bars);
  analysis.tradeSetups=[{id:'replay-check',side:'long',label:'watch',kind:'buy-watch',status:'conditional',
    price:110,invalidationPrice:105,trigger:'break',invalidation:'跌破结构低点',basis:'confirmed structure',
    anchor:{index:90,time:bars[90].time,price:106},offset:1}];
  const result=buildComprehensiveAssessment({analysis,candles:bars,market:'crypto',interval:'1h',asOf:bars[99].time,observedPrice:null});
  assert.equal(result.invalidations.find(x=>x.source==='buy-watch')?.quoteStatus,'unavailable');
});


test('a single directional source cannot produce a scored market decision',()=>{
  const bars=candles(100), analysis=prepared(bars);
  delete analysis.confluence;
  const result=buildComprehensiveAssessment({analysis,candles:bars,market:'crypto',interval:'1h'});
  assert.equal(result.decision,'INSUFFICIENT_DATA');
  assert.equal(result.bullScore,null);
  assert.match(result.note,/独立方向证据不足两个来源/);
});

test('higher-timeframe opposition forces WAIT even when lower-timeframe scores have a gap',()=>{
  const bars=candles(100), analysis=prepared(bars);
  analysis.bias.long=100; analysis.bias.short=0;
  analysis.confluence!.macd.direction='long';
  analysis.confluence!.volume.priceDirection='long';
  analysis.confluence!.higher.direction='short';
  const result=buildComprehensiveAssessment({analysis,candles:bars,market:'crypto',interval:'1h'});
  assert.equal(result.decision,'WAIT');
  assert.ok(result.bullScore!==null&&result.bearScore!==null);
  assert.ok(result.riskReasons.some(x=>x.includes('降为观望')));
});


test('missing, neutral, loading or imported higher-timeframe evidence cannot produce a directional decision',()=>{
  const statuses=['none','loading','imported','insufficient','stale','mismatch','error'] as const;
  for(const status of statuses){
    const bars=candles(100),analysis=prepared(bars);
    analysis.confluence!.higher.status=status;
    const result=buildComprehensiveAssessment({analysis,candles:bars,market:'crypto',interval:'1h'});
    assert.equal(result.decision,'WAIT',status+' higher-timeframe status must not be treated as aligned');
    assert.ok(result.risk==='MEDIUM'||result.risk==='HIGH',status+' missing confirmation must raise risk');
    assert.ok(result.riskReasons.some(x=>x.includes('高周期')));
  }
  const bars=candles(100),analysis=prepared(bars);
  analysis.confluence!.higher.direction='neutral';
  const neutral=buildComprehensiveAssessment({analysis,candles:bars,market:'crypto',interval:'1h'});
  assert.equal(neutral.decision,'WAIT');
  assert.ok(neutral.riskReasons.some(x=>x.includes('高周期方向中性')));
});
