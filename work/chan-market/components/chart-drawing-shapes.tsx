"use client";

import {useMemo, type ReactNode} from 'react';
import {useLanguage} from '@/lib/language';
import type {Candle} from '@/lib/market-types';
import {channelBoundary,clipLine,drawingTools,regressionBand,type Mark,type Pixel,type Plot,type Point,type Tool} from '@/lib/chart-drawing-model';

type ShapeProps = Plot & {
  marks:readonly Mark[];tool:Tool|null;anchors:readonly Point[];preview:Point|null;
  xFor:(time:number,barOffset?:number)=>number|null;y:(price:number)=>number;
  cutoff:number;clipId:string;priceText:(n:number)=>string;candles:readonly Candle[];
  selectedId?:string|null;
};
type MarkProps = Pick<ShapeProps,'xFor'|'y'|'priceText'|'candles'> & {
  mark:Mark;plot:Plot;draft:boolean;selected:boolean;editing:boolean
};

function DrawingShape({mark,plot,draft,selected,editing,xFor,y,priceText,candles}:MarkProps){
  const {t}=useLanguage();
  const {start,end,third,tool}=mark;
  const {left,right,top,bottom}=plot;
  const fit=useMemo(()=>tool==='regress'&&end?regressionBand(candles,start,end):null,[tool,start,end,candles]);
  const pixel=(point:Point|undefined):Pixel|null=>{
    if(!point)return null;
    const x=xFor(point.time,point.barOffset);
    return x===null?null:{x,y:y(point.price)};
  };
  const a=pixel(start),b=pixel(end),c=pixel(third);
  const visuals:ReactNode[]=[],handles:ReactNode[]=[];
  const interactive=!draft&&!editing;
  const ink=drawingTools[tool].group==='channel'?'var(--chart-vwap)':'var(--chart-pen)';
  function line(key:string,from:Pixel,to:Pixel,kind:'segment'|'ray'|'extended'='segment',dashed=false){
    const seg=clipLine(from,to,plot,kind);
    if(!seg)return;
    visuals.push(<g key={key} pointerEvents="none">
      <line {...seg} stroke={ink} strokeWidth={selected?2.2:1.7} strokeDasharray={draft||dashed?'5 3':undefined}/>
      {interactive&&<line {...seg} data-drawing-id={mark.id} data-handle="body" stroke="transparent" strokeWidth={12} pointerEvents="stroke"/>}
    </g>);
  }
  function caption(p:Pixel,text:string) {
    // Place the label on the inward side when an endpoint is near the right axis.
    const anchor=p.x>(left+right)/2?'end':'start',x=Math.max(left+4,Math.min(right-4,p.x));
    visuals.push(<text key="label" pointerEvents="none" x={x} y={Math.max(top+13,Math.min(bottom-3,p.y-6))}
      textAnchor={anchor} style={{fill:ink}}>{text}</text>);
  }
  function handle(p:Pixel|null,key:'start'|'end'|'third'){
    if(!p || (!draft&&!selected))return;
    handles.push(<g key={key}><circle cx={p.x} cy={p.y} r={3.5} stroke={ink} fill="var(--chart-paper)" strokeWidth={1.7}/>
      {interactive&&<circle cx={p.x} cy={p.y} r={8} data-drawing-id={mark.id} data-handle={key} fill="transparent" pointerEvents="all"/>}</g>);
  }
  if(tool==='horizontal'||tool==='hray'||tool==='cross'){
    const row=y(start.price);
    if(tool!=='hray'||a){
      const begin=tool==='hray'&&a?a.x:left;
      if(begin<right){
        line('h',{x:begin,y:row},{x:right,y:row});
        if(tool!=='cross'&&row>=top&&row<=bottom)caption({x:Math.max(left+4,begin+4),y:row},priceText(start.price));
      }
    }
  }
  if((tool==='vertical'||tool==='cross')&&a)line('v',{x:a.x,y:top},{x:a.x,y:bottom});
  if(a&&b&&end){
    if(tool==='regress'){
      if(fit){
        const x1=xFor(fit.from),x2=xFor(fit.to);
        if(x1!==null&&x2!==null){
          for(const offset of [-1,0,1]){
            line('regression'+offset,{x:x1,y:y(fit.start+offset*fit.width)},{x:x2,y:y(fit.end+offset*fit.width)},'segment',offset!==0);
          }
        }
      }else{
        line('range',a,b,'segment',true);
        caption(b,t('回归需选取至少两根已载入的K线','Select at least two loaded bars for regression'));
      }
    }else if(tool==='box'){
      visuals.push(<rect key="zone" data-drawing-id={mark.id} data-handle="body" x={Math.min(a.x,b.x)} y={Math.min(a.y,b.y)}
        width={Math.max(1,Math.abs(a.x-b.x))} height={Math.max(1,Math.abs(a.y-b.y))}
        fill={ink} fillOpacity=".08" stroke={ink} strokeWidth="1.5" strokeDasharray={draft?'4 3':undefined} pointerEvents={interactive?'all':'none'}/>);
    }else if(tool==='parallel'||tool==='flat'||tool==='disjoint'){
      line('first',a,b,'extended');
      if(c){
        const [f,g]=channelBoundary(tool,a,b,c);
        line('second',f,g,'extended');
        line('anchor-link',a,f,'segment',true);
      }
    }else{
      const kind=tool==='ray'?'ray':tool==='extended'?'extended':'segment';
      line('line',a,b,kind);
      if(tool==='info'||tool==='measure'){
        const delta=end.price-start.price,percent=start.price===0?null:100*delta/Math.abs(start.price);
        const metrics=(delta>0?'+':'')+priceText(delta)+(percent===null?'':` (${percent>0?'+':''}${percent.toFixed(2)}%)`);
        caption({x:(a.x+b.x)/2,y:(a.y+b.y)/2},metrics);
      }
      if(tool==='trendAngle'){
        const degrees=Math.atan2(a.y-b.y,b.x-a.x)*180/Math.PI;
        caption(b,`${degrees.toFixed(1)}°`);
      }
    }
  }
  handle(a,'start');handle(b,'end');handle(c,'third');
  return <g className="manual-chart-mark" data-drawing={tool} data-drawing-id={draft?undefined:mark.id}
    data-drawing-preview={draft||undefined} data-selected={selected||undefined} aria-label={t(...drawingTools[tool].label)} fill="none" pointerEvents="none">
    <title>{t(...drawingTools[tool].label)}</title>{visuals}{handles}
  </g>;
}

export function ManualMarks({marks,tool,anchors,preview,xFor,y,left,right,top,bottom,cutoff,clipId,priceText,candles,selectedId}:ShapeProps){
  const points=preview?[...anchors,preview]:anchors;
  const draft=tool&&points.length?{id:'preview',tool,start:points[0],end:points[1],third:points[2]}:null;
  const plot={left,right,top,bottom};
  return <g clipPath={`url(#${clipId})`} data-testid="manual-chart-drawings">
    {(draft?[...marks,draft]:marks).map(mark=>{
      if([mark.start,mark.end,mark.third].some(point=>point&&point.time>cutoff))return null;
      return <DrawingShape key={mark.id} mark={mark} draft={mark===draft} selected={mark.id===selectedId}
        editing={tool!==null} plot={plot} xFor={xFor} y={y} priceText={priceText} candles={candles}/>;
    })}
  </g>;
}
