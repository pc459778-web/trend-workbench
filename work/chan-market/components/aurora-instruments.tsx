'use client';

import {useEffect,useId,useRef} from 'react';
import {ChartSpline} from 'lucide-react';
import {useLanguage} from '@/lib/language';

type Bar={close:number;high:number;low:number;volume:number};

// The mirrored paths meet at the two notches. Both sides are purely decorative.
export function DuelFrame(){
  const id=useId().replace(/[^a-zA-Z0-9]/g,'')+'duel';
  const side="M110 4H59L55 2H37L25 14V34L37 46H55L59 44H110";
  return <svg className="aurora-duel" viewBox="0 0 220 48" preserveAspectRatio="none" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id={id}>
        <stop stopColor="#105867"/>
        <stop offset=".46" stopColor="#112641"/>
        <stop offset=".54" stopColor="#20203e"/>
        <stop offset="1" stopColor="#6c264a"/>
      </linearGradient>
    </defs>
    <path d="M110 4H161L165 2H183L195 14V34L183 46H165L161 44H110H59L55 46H37L25 34V14L37 2H55L59 4Z" fill={`url(#${id})`}/>
    {[false,true].map(right=><g key={String(right)} transform={right?'translate(220 0) scale(-1 1)':undefined}
      color={right?'#ff749e':'#45fce0'} stroke="currentColor" strokeLinejoin="round">
      <path d={side} strokeWidth="1.35" opacity=".87"/>
      <path d="M29 21V15L39 5H52 M29 27V33L39 43H52" opacity=".54"/>
      <path className="duel-fuse" pathLength="100" d={side} strokeWidth="3.6" strokeDasharray="25 75" opacity=".38"/>
      <path className="duel-fuse duel-spark" pathLength="100" d={side} stroke="white" strokeWidth="1.8" strokeDasharray="9 91"/>
      <g className="duel-wing" stroke="none" fill="currentColor">
        <path d="M19 14L14 24L19 34H22L18 24L22 14Z"/>
        <path d="M12 16L8 24L12 32H15L11 24L15 16Z" opacity=".6"/>
        <path d="M6 19L3 24L6 29H8L6 24L8 19Z" opacity=".3"/>
      </g>
    </g>)}
  </svg>;
}

// Use only the same prefix as the price heading, including during replay.
export function QuoteRibbon({bars,streaming,format,interval}:{
  bars:Bar[];streaming:boolean;format:(price:number)=>string;interval:string;
}){
  const {t}=useLanguage();
  const id=useId().replace(/[^a-zA-Z0-9]/g,'');
  const recent=bars.slice(-24);
  if(recent.length<2||recent.some(b=>![b.low,b.high,b.close].every(Number.isFinite)))return null;
  const high=Math.max(...recent.map(b=>b.high)),low=Math.min(...recent.map(b=>b.low));
  const vol=Math.max(1,...recent.map(b=>Number.isFinite(b.volume)?b.volume:0));
  const x=(i:number)=>5+i*150/(recent.length-1);
  const y=(v:number)=>high===low?24:42-(v-low)*36/(high-low);
  const stroke='M'+recent.map((b,i)=>x(i)+','+y(b.close)).join(' L');
  const end=recent[recent.length-1];
  return <section className="aurora-ribbon panel" data-streaming={streaming}>
    <div className="card-top">
      <span><ChartSpline size={16}/>{t('近 '+recent.length+' 根 K 线','Last '+recent.length+' bars')}</span>
      <b>{interval}</b>
    </div>
    <div className="aurora-ribbon-plot">
      <svg viewBox="0 0 164 64" fill="none" aria-hidden="true">
        <defs><linearGradient id={id+'r'} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".42"/><stop offset="1" stopColor="currentColor" stopOpacity="0"/>
        </linearGradient></defs>
        <path d="M3 6H158M3 24H158M3 42H158" stroke="#36526f" strokeDasharray="2 3" strokeWidth=".75"/>
        {recent.map((b,i)=>Number.isFinite(b.volume)&&b.volume>0&&<path key={i} d={'M'+x(i)+' 62v-'+(b.volume/vol*15)}
          stroke="currentColor" opacity=".55" strokeWidth="3.6"/>)}
        <path d={stroke+' V49H5Z'} fill={'url(#'+id+'r)'}/>
        <path d={stroke} stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"/>
        {streaming&&<path className="aurora-tracer" d={stroke} pathLength="100" stroke="#e3fdff" strokeWidth="2" strokeLinecap="round" strokeDasharray="9 91"/>}
        <circle cx="155" cy={y(end.close)} r="2.8" fill="currentColor"/>
        {streaming&&<circle className="aurora-echo" cx="155" cy={y(end.close)} r="5" stroke="currentColor"/>}
      </svg>
      <dl>
        <div><dt>{t('高','H')}</dt><dd>{format(high)}</dd></div>
        <div><dt>{t('低','L')}</dt><dd>{format(low)}</dd></div>
      </dl>
    </div>
  </section>;
}

const circle=Math.PI*2;
const mint='#38efc5',rose='#ff6489',ice='#7cd7ff';

// A graduated circular scale divided at the existing structural bias. The
// gyroscope and orbit are decorative. Neither is an estimate of price.
function drawDial(ctx:CanvasRenderingContext2D,time:number,long:number|null){
  const bull=long==null?.5:Math.max(0,Math.min(1,long/100));
  const top=-Math.PI/2;
  const split=top-circle*bull;
  const color=long===null||long===50?ice:bull>.5?mint:rose;
  function arc(r:number,start:number,end:number,tint:string,width:number){
    if(end<=start)return;
    ctx.beginPath();ctx.arc(0,0,r,start,end);ctx.strokeStyle=tint;ctx.lineWidth=width;ctx.stroke();
  }
  function glow(x:number,y:number,r:number,tint:string){
    const g=ctx.createRadialGradient(x,y,0,x,y,r);
    g.addColorStop(0,tint);g.addColorStop(1,'transparent');
    ctx.fillStyle=g;ctx.fillRect(x-r,y-r,2*r,2*r);
  }
  function point(x:number,y:number,r:number,tint:string){
    glow(x,y,r*5,tint+'aa');
    ctx.beginPath();ctx.arc(x,y,r,0,circle);ctx.fillStyle='#ebffff';ctx.fill();
  }
  glow(0,0,82,color+'34');
  ctx.save();
  for(let i=0;i<100;i++){
    const tone=long===null?ice:(i<bull*100?mint:rose);
    ctx.fillStyle=tone+(i%5?'75':'fc');
    ctx.fillRect(-.5,-(i%5?76:79),i%5?1:1.35,i%5?4:7);
    ctx.rotate(-circle/100);
  }
  ctx.restore();
  if(long===null)arc(67,0,circle,'#39536b',2);
  else{
    arc(67,split,top,mint+'37',9);arc(67,top-circle,split,rose+'37',9);
    arc(67,split,top,mint,3);arc(67,top-circle,split,rose,3);
    point(Math.cos(split)*67,Math.sin(split)*67,2.5,'#ffffff');
  }
  for(let i=0;i<4;i++){
    const a=i*Math.PI/2+time*.32;
    arc(59,a,a+1.16,ice+'55',.7);
    arc(58,a,a+.25,'#bbe0ff98',1.6);
    const b=i*Math.PI/2-time*.45;
    arc(84,b,b+.6,ice+'70',.6);
    arc(84,b,b+.11,ice+'b0',1);
  }
  // The two opposed arcs carry short trails toward the divider. The tick marks,
  // divider and pointer stay fixed to the actual reading.
  if(long!==null){
    for(let side=0;side<2;side++){
      const tone=side?rose:mint;
      const spread=side?1-bull:bull;
      if(!spread)continue;
      const sweep=(time*.34+side*.3)%1;
      for(let i=0;i<32;i++){
        const f=sweep-i*.005;
        if(f<0)break;
        const a=top+(side?1:-1)*circle*spread*f;
        const radius=62.5-Math.sin(Math.PI*f)*1.5;
        ctx.fillStyle=tone;
        ctx.globalAlpha=.9*(1-i/32);
        ctx.fillRect(radius*Math.cos(a)-.7,radius*Math.sin(a)-.7,1.6,1.6);
      }
      ctx.globalAlpha=1;
      const a=top+(side?1:-1)*circle*spread*sweep;
      point(Math.cos(a)*62,Math.sin(a)*62,1.8,tone);
    }
  }
  // Tilted three-dimensional hoops, drawn as back and front halves.
  function hoops(front:boolean){
    for(let k=0;k<3;k++){
      const phi=k*Math.PI/3+time*.21;
      const c=Math.cos(phi),s=Math.sin(phi);
      const phase=time*(.9+.21*k)+k*2.35;
      const r=49+k, height=14+7*Math.cos(time*.65+k);
      const tone=k===0?mint:k===1?rose:ice;
      const locate=(a:number)=>{
        const x=Math.cos(a)*r,y=Math.sin(a)*height;
        return {x:c*x-s*y,y:s*x+c*y};
      };
      ctx.beginPath();
      for(let j=0;j<=40;j++){
        const p=locate((front?0:Math.PI)+Math.PI*j/40);
        ctx.lineTo(p.x,p.y);
      }
      ctx.lineWidth=front?1:.65;ctx.strokeStyle=tone+(front?'aa':'64');ctx.stroke();
      for(let j=1;j<=18;j++){
        const a=phase-j*.06;
        if((Math.sin(a)>0)!==front)continue;
        const p=locate(a);
        ctx.fillStyle=tone;ctx.globalAlpha=(1-j/18)*.9;
        ctx.fillRect(p.x-.8,p.y-.8,1.6,1.6);
      }
      ctx.globalAlpha=1;
      if((Math.sin(phase)>0)===front){
        const p=locate(phase);point(p.x,p.y,1.65,tone);
      }
    }
  }
  hoops(false);
  ctx.save();
  ctx.rotate((.5-bull)*Math.PI*.65);
  // Double-ended compass. The larger tip points into the dominant half.
  const angle=.55+time*.85;
  for(let i=0;i<6;i++){
    const a=angle+i*circle/6,b=a+circle/6;
    if(Math.sin((a+b)/2)<0)continue;
    const x=15*Math.cos(a),y=6*Math.sin(a),u=15*Math.cos(b),v=6*Math.sin(b);
    for(const side of [-1,1]){
      const tip=side===-1?-39:27;
      const fill=ctx.createLinearGradient(0,tip,(x+u)/2,(y+v)/2+1);
      fill.addColorStop(0,'#ffffff');fill.addColorStop(.25,side===-1?color:ice);
      fill.addColorStop(1,side===-1?'#331c45':'#0c304e');
      ctx.beginPath();ctx.moveTo(0,tip);ctx.lineTo(x,y);ctx.lineTo(u,v);ctx.closePath();
      ctx.globalAlpha=.62+.36*Math.cos(a+.3);ctx.fillStyle=fill;ctx.fill();
      ctx.globalAlpha=1;ctx.strokeStyle=side===-1?color:'#91e7ff';ctx.lineWidth=.7;ctx.stroke();
    }
  }
  point(0,-39,2,color);
  ctx.restore();hoops(true);
  glow(0,0,15,'#92caff7c');point(0,0,2,'#d4ffff');
}

export function BiasDial({long}:{long?:number}){
  const canvas=useRef<HTMLCanvasElement>(null);
  const reading=useRef<number|null>(null);
  const refresh=useRef<()=>void>(undefined);
  useEffect(()=>{
    reading.current=typeof long==='number'&&Number.isFinite(long)?long:null;
    refresh.current?.();
  },[long]);
  useEffect(()=>{
    const node=canvas.current;
    const ctx=node?.getContext('2d');
    if(!node||!ctx)return;
    const reduce=matchMedia('(prefers-reduced-motion:reduce)');
    let frame=0,last=0,clock=0,visible=false;
    const paint=()=>{
      ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,node.width,node.height);
      const k=node.width/180;
      ctx.setTransform(k,0,0,k,node.width/2,node.height/2);
      drawDial(ctx,clock,reading.current);
    };
    const step=(now:number)=>{
      if(now-last>=39){
        clock+=Math.min(80,now-last)/1000;last=now;
        paint();
      }
      frame=requestAnimationFrame(step);
    };
    const sync=()=>{
      cancelAnimationFrame(frame);
      if(!visible||document.hidden)return;
      paint();
      if(!reduce.matches){last=performance.now();frame=requestAnimationFrame(step);}
    };
    const observer=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;sync();});
    observer.observe(node);
    reduce.addEventListener('change',sync);
    document.addEventListener('visibilitychange',sync);
    refresh.current=paint;
    return ()=>{
      refresh.current=undefined;cancelAnimationFrame(frame);observer.disconnect();
      reduce.removeEventListener('change',sync);document.removeEventListener('visibilitychange',sync);
    };
  },[]);
  return <canvas className="aurora-compass" width="360" height="360" ref={canvas} aria-hidden="true"/>;
}

export function MarketGlobe(){
  return <svg className="aurora-globe" width="45" height="36" viewBox="0 0 45 36" aria-hidden="true" fill="none">
    <g transform="rotate(-18 23 18)" stroke="currentColor" strokeWidth=".75">
      <circle cx="23" cy="18" r="13.5" fill="#38acd42b" opacity=".8"/>
      <ellipse cx="23" cy="18" rx="7.5" ry="13.5" opacity=".62"/>
      <path d="M23 4.5v27M10 18h26M12 10q10 7 22 0M12 26q10-7 22 0" opacity=".6"/>
      <ellipse cx="23" cy="18" rx="21.5" ry="4.5" opacity=".46"/>
      <ellipse className="aurora-orbiter" cx="23" cy="18" rx="21.5" ry="4.5" pathLength="90" strokeDasharray="5 85" strokeLinecap="round" strokeWidth="1.8"/>
    </g>
  </svg>;
}

export function EvidenceBars({values,signed=false}:{values:number[];signed?:boolean}){
  if(values.length<3||!values.every(Number.isFinite))return null;
  const max=Math.max(...values.map(Math.abs));
  if(!max)return null;
  const zero=signed?12:23;
  return <svg className="aurora-evidence" width="96" height="24" viewBox="0 0 96 24" aria-hidden="true">
    <path d={'M0 '+zero+'H96'} stroke="#334763" strokeWidth=".8"/>
    {values.map((v,i)=>{
      const h=Math.abs(v)/max*(zero-1);
      return <rect key={i} x={96-(values.length-i)*4} width="2.6" rx=".5"
        height={h} y={v<0?zero:zero-h} fill={signed?(v<0?'var(--red)':'var(--green)'):'var(--blue)'}
        opacity={.45+.55*(i+1)/values.length}/>;
    })}
  </svg>;
}
