import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateSpotArchiveCoverage} from '../lib/spot-archive-coverage.ts';

const base=1_800_000_000;
const rows=(times:number[],patch:{flow?:{limited?:boolean}|null;book?:{limited?:boolean}|null}={})=>times.map(asOf=>({symbol:'BTCUSDT',source:'Binance' as const,asOf,...patch}));

test('reports reasonably continuous five-second archive coverage',()=>{
 const result=evaluateSpotArchiveCoverage(rows([base,base+5,base+10,base+15]),{symbol:'BTCUSDT',source:'Binance',now:base+16});
 assert.equal(result.state,'good');assert.equal(result.count,4);assert.equal(result.coveragePct,100);
 assert.equal(result.medianIntervalSeconds,5);assert.equal(result.gapCount,0);
});
test('reports missing slots and partial coverage without interpolating them',()=>{
 const result=evaluateSpotArchiveCoverage(rows([base,base+5,base+10,base+15,base+40]),{symbol:'BTCUSDT',source:'Binance',now:base+31});
 assert.equal(result.state,'partial');assert.equal(result.gapCount,1);assert.equal(result.missingSlots,4);
 assert.ok(Math.abs(result.coveragePct!-5/9*100)<1e-9);
});
test('marks sparse, limited, and insufficient archives explicitly',()=>{
 const sparse=evaluateSpotArchiveCoverage(rows([base,base+60]),{symbol:'BTCUSDT',source:'Binance',now:base+61});
 assert.equal(sparse.state,'sparse');
 const partial=evaluateSpotArchiveCoverage(rows([base,base+5],{flow:{limited:true}}),{symbol:'BTCUSDT',source:'Binance',now:base+6});
 assert.equal(partial.state,'partial');assert.equal(partial.limitedCount,2);
 const insufficient=evaluateSpotArchiveCoverage(rows([base]),{symbol:'BTCUSDT',source:'Binance',now:base+1});
 assert.equal(insufficient.state,'insufficient');
});
test('rejects mixed venue, future, and non-chronological snapshots',()=>{
 assert.equal(evaluateSpotArchiveCoverage([...rows([base]),{symbol:'BTCUSDT',source:'OKX',asOf:base+5}],{symbol:'BTCUSDT',source:'Binance',now:base+10}).state,'unavailable');
 assert.equal(evaluateSpotArchiveCoverage(rows([base,base+5]),{symbol:'BTCUSDT',source:'Binance',now:base+4}).state,'unavailable');
 assert.equal(evaluateSpotArchiveCoverage(rows([base+5,base]),{symbol:'BTCUSDT',source:'Binance',now:base+10}).state,'unavailable');
});
