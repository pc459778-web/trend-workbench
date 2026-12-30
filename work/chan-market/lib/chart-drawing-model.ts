import type {Candle} from './market-types';

type DrawingTool = {label:readonly [string,string];points:1|2|3;group:'line'|'channel'|'measure';shortcut?:string};
const definitions = {
  trend: {label:['趋势线','Trend line'],points:2,group:'line',shortcut:'Alt+T'},
  ray: {label:['射线','Ray'],points:2,group:'line'},
  info: {label:['信息线','Info line'],points:2,group:'line'},
  extended: {label:['延长线','Extended line'],points:2,group:'line'},
  trendAngle: {label:['趋势角度','Trend angle'],points:2,group:'line'},
  horizontal: {label:['水平线','Horizontal line'],points:1,group:'line',shortcut:'Alt+H'},
  hray: {label:['水平射线','Horizontal ray'],points:1,group:'line',shortcut:'Alt+J'},
  vertical: {label:['垂直线','Vertical line'],points:1,group:'line',shortcut:'Alt+V'},
  cross: {label:['横线','Cross line'],points:1,group:'line',shortcut:'Alt+C'},
  parallel: {label:['平行通道','Parallel channel'],points:3,group:'channel'},
  regress: {label:['回归趋势','Regression trend'],points:2,group:'channel'},
  flat: {label:['平顶/平底','Flat top/bottom'],points:3,group:'channel'},
  disjoint: {label:['不相交通道','Disjoint channel'],points:3,group:'channel'},
  box: {label:['矩形区间','Price zone'],points:2,group:'measure'},
  measure: {label:['区间测量','Measure'],points:2,group:'measure'},
} as const satisfies Record<string,DrawingTool>;
export type Tool = keyof typeof definitions;
export const drawingTools:Record<Tool,DrawingTool> = definitions;
export type Point = {time:number;price:number;barOffset?:number};
export type Mark = {id:string;tool:Tool;start:Point;end?:Point;third?:Point};
export type Pixel = {x:number;y:number};
export type Plot = {left:number;right:number;top:number;bottom:number};
type LineKind = 'segment'|'ray'|'extended';

/** Intersect the parametric line with each pair of plot edges. */
export function clipLine(a:Pixel,b:Pixel,plot:Plot,kind:LineKind='segment') {
  let min=kind==='extended'?-Infinity:0, max=kind==='segment'?1:Infinity;
  const dx=b.x-a.x, dy=b.y-a.y;
  if(dx===0 && dy===0)return null;
  for(const [origin,delta,low,high] of [[a.x,dx,plot.left,plot.right],[a.y,dy,plot.top,plot.bottom]]) {
    if(delta===0){if(origin<low||origin>high)return null;continue;}
    const t0=(low-origin)/delta,t1=(high-origin)/delta;
    min=Math.max(min,Math.min(t0,t1));
    max=Math.min(max,Math.max(t0,t1));
    if(min>max)return null;
  }
  return {x1:a.x+dx*min,y1:a.y+dy*min,x2:a.x+dx*max,y2:a.y+dy*max};
}

export function channelBoundary(tool:'parallel'|'flat'|'disjoint',a:Pixel,b:Pixel,c:Pixel):[Pixel,Pixel] {
  if(tool==='flat')return [{x:a.x,y:c.y},{x:b.x,y:c.y}];
  const dx=b.x-a.x,dy=b.y-a.y;
  // The third handle locates the second boundary. On a disjoint channel
  // it marks its starting end, while a parallel channel uses its far end.
  if(tool==='disjoint')return [c,{x:c.x+dx,y:c.y+dy}];
  return [{x:c.x-dx,y:c.y-dy},c];
}

/** Fit close against bar number. The band encloses the largest absolute close residual. */
export function regressionBand(candles:readonly Pick<Candle,'time'|'close'>[],from:Point,to:Point) {
  function anchorIndex(point:Point){
    let low=0,high=candles.length;
    while(low<high){
      const m=(low+high)>>>1;
      if(candles[m].time<point.time)low=m+1;else high=m;
    }
    return candles[low]?.time===point.time?low+Math.round(point.barOffset??0):NaN;
  }
  const a=anchorIndex(from),b=anchorIndex(to);
  const first=Math.min(a,b),end=Math.max(a,b)+1;
  const count=end-first;
  if(!Number.isSafeInteger(count)||count<2||first<0||end>candles.length)return null;
  const midIndex=(count-1)/2,base=candles[first].close;
  let priceSum=0,covariance=0;
  for(let i=0;i<count;i++){
    const diff=candles[first+i].close-base;
    priceSum+=diff;
    covariance+=(i-midIndex)*diff;
  }
  const slope=covariance/(count*(count*count-1)/12);
  const start=base+priceSum/count-slope*midIndex;
  let width=0;
  for(let i=0;i<count;i++)width=Math.max(width,Math.abs(candles[first+i].close-(start+slope*i)));
  return {from:candles[first].time,to:candles[end-1].time,start,end:start+slope*(count-1),width};
}
