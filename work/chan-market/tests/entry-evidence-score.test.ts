import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateEntryEvidence } from '../lib/entry-evidence-score.ts';
import type { Analysis } from '../lib/market-types.ts';
import type { MarketForecast } from '../lib/forecast-types.ts';

function fixture(overrides:Record<string,unknown>={}) {
  const analysis={
    macd:Array.from({length:40},(_,i)=>({time:i,dif:1,dea:0,hist:1})),
    input:{market:'crypto',interval:'5m',symbol:'BTCUSDT',count:40,firstTime:1,lastBar:{time:40,open:100,high:102,low:99,close:101,volume:100,closed:true}},
    bias:{long:70,short:30,label:'结构偏多',factors:[
      {name:'中枢位置',value:18,detail:'价格位于中枢上方'},
      {name:'线段方向',value:12,detail:'最近确认线段向上'},
      {name:'最近笔',value:7,detail:'最近确认笔向上'},
      {name:'MACD动量',value:10,detail:'动量偏强'},
    ]},
    confluence:{asOf:40,macd:{status:'ready',direction:'long',momentum:'strengthening'},volume:{status:'ready',priceDirection:'long',participation:'expanded'}},
  } as unknown as Analysis;
  const forecast={
    status:'ready',direction:'long',asOf:40,structureAsOf:40,referencePrice:101,
    timeframeAssessment:{reason:'ready',status:'aligned',asOf:40,higherAsOf:35,higherDirection:'long',higherInterval:'15m'},
    regime:{status:'ready',state:'trend',direction:'long'},
    long:{status:'ready',invalidationPrice:98,targets:[{price:108}]},
  } as unknown as MarketForecast;
  return {analysis,forecast,...overrides};
}
test('calculates a transparent evidence score from a complete aligned snapshot',()=>{
  const {analysis,forecast}=fixture();
  const result=calculateEntryEvidence(analysis,forecast);
  assert.equal(result.status,'ready');
  assert.equal(result.direction,'long');
  assert.equal(result.coveragePct,100);
  assert.equal(result.components.length,6);
  assert.ok(result.score!==null&&result.score>=0&&result.score<=100);
});
test('does not score when higher timeframe is unavailable or mismatched',()=>{
  const {analysis,forecast}=fixture();
  const mismatch={...forecast,timeframeAssessment:{...forecast.timeframeAssessment,reason:'snapshot-mismatch'}} as MarketForecast;
  const result=calculateEntryEvidence(analysis,mismatch);
  assert.equal(result.status,'insufficient');
  assert.equal(result.score,null);
});
test('does not score stale market data',()=>{
  const {analysis,forecast}=fixture();
  assert.equal(calculateEntryEvidence(analysis,forecast,false).score,null);
});
test('does not score a neutral direction',()=>{
  const {analysis,forecast}=fixture();
  const neutral={...forecast,direction:'neutral'} as MarketForecast;
  assert.equal(calculateEntryEvidence(analysis,neutral).score,null);
});
test('warns explicitly when higher and lower timeframes conflict',()=>{
  const {analysis,forecast}=fixture();
  const conflict={...forecast,timeframeAssessment:{...forecast.timeframeAssessment,status:'countertrend',higherDirection:'short'}} as MarketForecast;
  const result=calculateEntryEvidence(analysis,conflict);
  assert.equal(result.status,'ready');
  assert.ok(result.warnings.some(w=>w.includes('高低周期方向冲突')));
});
