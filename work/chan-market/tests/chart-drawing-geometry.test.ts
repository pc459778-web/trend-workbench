import {strict as assert} from 'node:assert';
import test from 'node:test';
import {channelBoundary,clipLine,drawingTools,regressionBand,type Point} from '../lib/chart-drawing-model.ts';

const plot={left:0,right:10,top:0,bottom:10};
test('both endpoints can lie outside the price viewport without reversing the ray',()=>{
  assert.deepEqual(clipLine({x:12,y:5},{x:11,y:5},plot,'ray'),{x1:10,y1:5,x2:0,y2:5});
  assert.equal(clipLine({x:12,y:5},{x:13,y:5},plot,'ray'),null);
  assert.deepEqual(clipLine({x:12,y:5},{x:13,y:5},plot,'extended'),{x1:0,y1:5,x2:10,y2:5});
  assert.deepEqual(clipLine({x:4,y:2},{x:4,y:6},plot,'ray'),{x1:4,y1:2,x2:4,y2:10});
  assert.deepEqual(clipLine({x:-3,y:13},{x:15,y:-5},plot),{x1:0,y1:10,x2:10,y2:0});
  assert.equal(clipLine({x:4,y:2},{x:4,y:2},plot,'extended'),null);
});

test('the third point controls channel width and locates the appropriate edge',()=>{
  const a={x:10,y:15},b={x:22,y:3},c={x:30,y:20};
  assert.deepEqual(channelBoundary('parallel',a,b,c),[{x:18,y:32},c]);
  assert.deepEqual(channelBoundary('disjoint',a,b,c),[c,{x:42,y:8}]);
  assert.deepEqual(channelBoundary('flat',a,b,c),[{x:10,y:20},{x:22,y:20}]);
  assert.equal(drawingTools.parallel.points,3);
  assert.equal(drawingTools.regress.points,2);
  assert.equal(drawingTools.hray.shortcut,'Alt+J');
});

test('regression fits closes in bar order, including across time gaps, independently of clicked prices',()=>{
  const bars=[{time:10,close:10},{time:11,close:14},{time:400,close:12},{time:500,close:57}];
  const point=(time:number,barOffset=0):Point=>({time,price:800,barOffset});
  const band=regressionBand(bars,point(10),point(400));
  assert.deepEqual(band,{from:10,to:400,start:11,end:13,width:2});
  assert.deepEqual(regressionBand(bars,point(400),point(10)),band);
  assert.deepEqual(regressionBand(bars,point(500,-1.1),point(11,-1)),band);
  assert.deepEqual(regressionBand([{time:1,close:1},...bars],point(10),point(400)),band);
  assert.equal(regressionBand(bars,point(11,.1),point(11,-.1)),null);
  assert.equal(regressionBand(bars,point(400),point(500,1)),null);
  assert.equal(regressionBand(bars,point(8),point(400)),null);
});
