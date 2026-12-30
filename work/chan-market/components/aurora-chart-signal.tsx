"use client";

import {useEffect,useId,useRef,useState} from 'react';
import {useLanguage} from '@/lib/language';

type Props={
  left:number;right:number;top:number;bottom:number;
  cx:number;cy:number;volumeY:number;quote:number;color:string;
  startsAt?:number;closesAt:number;quiet:boolean;
};

// Only observed price changes enter this trace. Its x axis counts updates,
// not seconds. Remount it for a new symbol, candle or connection.
function QuoteStrip({price,x,y}:{price:number;x:number;y:number}){
  const {t}=useLanguage();
  const [ticks,setTicks]=useState([price]);
  if(ticks.at(-1)!==price)setTicks([...ticks.slice(-31),price]);
  if(ticks.length<2)return null;
  const low=Math.min(...ticks),high=Math.max(...ticks);
  const points=ticks.map((p,i)=>({x:93-(ticks.length-i-1)*3,y:5-10*(p-low)/(high-low||1)}));
  return <g transform={`translate(${x} ${y})`}>
    <text x="-7" y="3.5" fontSize="10" fill="var(--chart-muted)" textAnchor="end">{t('变价轨迹','TICKS')}</text>
    <path d="M0 0H93" stroke="#294866" strokeDasharray="2 3"/>
    <polyline points={points.map(p=>p.x+','+p.y).join(' ')} fill="none" stroke="#80cfff" strokeWidth="1.35" strokeLinejoin="round"/>
    <circle cx="93" cy={points.at(-1)!.y} r="2.2" fill="#c2f5ff"/>
  </g>;
}

export default function AuroraChartSignal({left,right,top,bottom,cx,cy,quote,volumeY,color,startsAt,closesAt,quiet}:Props){
  const {t}=useLanguage();
  const id=useId();
  const node=useRef<SVGGElement>(null);
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    const root=node.current;
    if(!root)return;
    let visible=true,timer:number|undefined;
    function sync(){
      const asleep=document.hidden||!visible;
      root?.classList.toggle('ac-asleep',asleep);
      window.clearInterval(timer);
      if(asleep)return;
      const update=()=>{
        const at=Date.now();
        setNow(at);
        if(at>=closesAt*1000)window.clearInterval(timer);
      };
      timer=window.setInterval(update,1000);
      update();
    }
    const observer=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;sync();});
    observer.observe(root);
    document.addEventListener('visibilitychange',sync);
    sync();
    return ()=>{window.clearInterval(timer);observer.disconnect();document.removeEventListener('visibilitychange',sync);};
  },[closesAt]);
  const remaining=Math.ceil(closesAt-now/1000);
  if(remaining<=0||(startsAt!==undefined&&startsAt>now/1000))return <g ref={node}/>;
  const progress=startsAt!==undefined&&startsAt<closesAt?(now/1000-startsAt)/(closesAt-startsAt):null;
  const width=right-left;
  const meter=width>445&&progress!=null;
  const barX=right-96,barY=bottom+17;
  return <g className="ac-signal" ref={node} pointerEvents="none" aria-hidden="true" color={color}>
    <defs>
      <linearGradient id={id+'-beam'}>
        <stop stopColor="currentColor" stopOpacity="0"/>
        <stop offset=".65" stopColor="currentColor" stopOpacity=".42"/>
        <stop offset=".99" stopColor="currentColor" stopOpacity=".75"/>
      </linearGradient>
      <linearGradient id={id+'-trace'}>
        <stop stopColor="currentColor" stopOpacity="0"/>
        <stop offset=".5" stopColor="currentColor" stopOpacity=".1"/>
        <stop offset="1" stopColor="currentColor" stopOpacity="0"/>
      </linearGradient>
      <radialGradient id={id+'-bloom'}>
        <stop stopColor="currentColor" stopOpacity=".78"/>
        <stop offset=".35" stopColor="currentColor" stopOpacity=".22"/>
        <stop offset="1" stopColor="currentColor" stopOpacity="0"/>
      </radialGradient>
    </defs>
    <g opacity={quiet?.23:1} className="ac-beacon">
      <rect x={cx-17} width="34" y={top} height={bottom-top} fill={`url(#${id}-trace)`}/>
      <line x1={cx} x2={cx} y1={top} y2={bottom} stroke="currentColor" strokeDasharray="1 6" opacity=".53"/>
      <path className="ac-volume-link" d={`M${cx} ${cy}V${bottom}`} stroke="currentColor" strokeDasharray="4 96"
        strokeWidth="1.5" pathLength="100" strokeLinecap="round" opacity=".73"/>
      <path d={`M${cx-3} ${top-3}h6l-3 4z M${cx-3} ${bottom+3}h6l-3 -4z`} fill="currentColor"/>
      <g transform={`translate(${left} ${cy})`}>
        <rect width={width} height="1" y="-.5" fill={`url(#${id}-beam)`} opacity=".68"/>
        <path className="ac-guide" d={`M0 0H${width}`} fill="none" pathLength="100"
          stroke="currentColor" strokeLinecap="round" strokeWidth="1.8" strokeDasharray="2 48" opacity=".82"/>
      </g>
      <g transform={`translate(${cx} ${cy})`}>
        <circle r="21" fill={`url(#${id}-bloom)`}/>
        <circle className="ac-ping" r="7" fill="none" stroke="currentColor" strokeWidth="1.3" opacity=".66"/>
        <circle className="ac-orbit" r="10" fill="none" stroke="currentColor" strokeDasharray="4 11.708" opacity=".85"/>
        <circle r="3.15" fill="#f6ffff" stroke="currentColor" strokeWidth="1.5"/>
      </g>
      {volumeY<bottom+58&&<path d={`M${cx-4} ${volumeY-.8}h8`} stroke="currentColor" strokeWidth="1.6"/>}
    </g>
    {width>300&&<g fontFamily="var(--mono),monospace" fontSize="11">
      {width>620&&<QuoteStrip price={quote} x={barX-260} y={barY}/>}
      {progress!=null&&<text x={(meter?barX:right)-8} y={barY+3.5} fill="var(--chart-muted)" textAnchor="end">
        {t('本根进度 ','BAR ')}<tspan fill="var(--chart-ink)">{(Math.floor(progress*1000)/10).toFixed(1)}%</tspan>
      </text>}
      {meter&&<g transform={`translate(${barX} ${barY})`}>
        <path d="M0 0H88" stroke="#233856" strokeWidth="6" strokeDasharray="3 1"/>
        <path d={'M0 0H'+88*progress} stroke="#71dbff" strokeWidth="6" strokeDasharray="3 1"/>
        <path d={'M'+88*progress+' -4v8'} stroke="#e8fcff" strokeWidth="1.5"/>
      </g>}
    </g>}
  </g>;
}
