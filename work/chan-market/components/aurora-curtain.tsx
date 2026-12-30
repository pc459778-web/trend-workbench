'use client';

import {useEffect, useRef} from 'react';

// The two ribbons share a light source but drift at different depths.
function aurora(ctx:CanvasRenderingContext2D,w:number,h:number) {
  const paint=ctx.createLinearGradient(0,0,w,0);
  for(const [u,color] of [[0,'#208bd8'],[.18,'#12dab5'],[.27,'#62ffda'],[.36,'#2cdcec'],
    [.46,'#4a85ff'],[.59,'#41ecff'],[.658,'#88bdff'],[.73,'#a98aff'],[.88,'#7154ec'],[1,'#3098f9']] as const)
    paint.addColorStop(u,color);
  // Keep navigation labels and the controls on a quiet part of the sky.
  const mask=ctx.createLinearGradient(0,0,w,0);
  for(const [u,a] of [[0,.09],[.11,.16],[.18,.74],[.257,1],[.35,.93],[.398,.55],
    [.434,.14],[.563,.15],[.603,.63],[.66,1],[.715,.88],[.77,.22],[.88,.09],[1,.06]])
    mask.addColorStop(u,`rgba(255,255,255,${a})`);
  let seed=511;
  const rnd=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const count=Math.min(1080,Math.ceil(w/1.75));
  const step=w/count;
  const edge=new Float32Array(count+1),rise=new Float32Array(count+1);
  const bend=new Float32Array(count+1),ray=new Float32Array(count+1);
  const dust=Array.from({length:Math.ceil(w/10)},()=>({
    u:rnd(),v:rnd(),p:rnd()*6.28,r:.26+rnd()**4*.85,s:.34+rnd()*.93
  }));
  const {sin,cos}=Math;
  return (t:number)=>{
    ctx.clearRect(0,0,w,h);
    ctx.globalCompositeOperation='lighter';
    ctx.lineJoin='round';
    ctx.strokeStyle=paint;
    for(let layer=0;layer<2;layer++){
      const phase=layer?0:2.17;
      for(let i=0;i<=count;i++){
        const u=i/count;
        const a=19.7*u+phase+t*(layer?.25:-.19);
        const b=41.7*u+1.24*sin(a*.65+t*.28)+phase+t*.37;
        const fold=b+.68*sin(b-.54*t)+.16*sin(3*b+.29*t);
        const d=sin(fold);
        edge[i]=h*((layer?.596:.47)+.153*sin(a)+.129*d+.052*sin(2.7*b+t*.58)
          +.018*sin(5.8*b-t*.4));
        rise[i]=h*(.64+.17*cos(a+phase)+.12*cos(b)+.057*sin(b*4+t*.59));
        bend[i]=h*(.23*sin(a-.52*t)+.07*cos(b*3));
        ray[i]=.45+.22*sin(2*fold)+.11*cos(41*b+.9*t)+.08*sin(72*b-t);
      }
      // A wide, soft falloff rises above the luminous hem. Varying the
      // elevation and sideways displacement fans the filaments out in space.
      function strand(v:number,width:number,alpha:number){
        ctx.globalAlpha=alpha*(layer?1:.53);
        ctx.lineWidth=width;ctx.beginPath();
        for(let i=0;i<=count;i++){
          const x=i*step+v*bend[i];
          const y=edge[i]-rise[i]*v;
          if(i)ctx.lineTo(x,y);else ctx.moveTo(x,y);
        }
        ctx.stroke();
      }
      for(let k=16;k>=0;k--){
        const v=k/16;
        strand(v,h*(.114+.135*v),.016+.058*(1-v)**2);
      }
      strand(0,h*.32,.045);
      strand(0,h*.16,.055);
      strand(0,h*.075,.104);
      for(let k=0;k<8;k++)strand(.021*k+.007*sin(.82*t+k),.6,.141-k*.013);
      strand(0,.92,.38);
      strand(-.064,.66,.115);
      if(layer){
        for(let band=0;band<4;band++){
          ctx.beginPath();
          for(let i=1;i<count;i++){
            const v=ray[i]-.1*band;
            if(v<=.01)continue;
            ctx.moveTo(i*step,edge[i]);
            ctx.lineTo(i*step+bend[i]*v,edge[i]-rise[i]*v);
          }
          ctx.lineWidth=.63;ctx.globalAlpha=.047;ctx.stroke();
        }
      }
    }
    ctx.fillStyle='#cefcff';
    for(const star of dust){
      const {u,v,p,r,s}=star;
      const x=w*u+4*sin(t*.19+p),y=h*v+3.4*cos(t*.25+p);
      const pulse=.5+.5*cos(s*t*1.9+p);
      ctx.globalAlpha=.18+.74*pulse;
      ctx.beginPath();ctx.arc(x,y,r,0,2*Math.PI);ctx.fill();
      if(r>.89){
        ctx.globalAlpha=.46*pulse*pulse;
        ctx.fillRect(x-4,y-.3,8,.6);ctx.fillRect(x-.3,y-2.8,.6,5.6);
      }
    }
    ctx.globalCompositeOperation='destination-in';
    ctx.globalAlpha=w<760?.37:w<1160?.72:.94;
    ctx.fillStyle=mask;ctx.fillRect(0,0,w,h);
    ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';
  };
}

export default function AuroraCurtain(){
  const ref=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const element=ref.current;
    const ctx=element?.getContext('2d');
    if(!element||!ctx)return;
    const motion=window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame=0,previous=0,elapsed=0;
    let draw:ReturnType<typeof aurora>|undefined;
    function tick(now:number){
      if(document.hidden||motion.matches||!draw)return;
      const dt=now-previous;
      if(dt>=1000/30-1){
        previous=now;
        elapsed+=Math.min(80,dt)/1000;
        draw(elapsed);
      }
      frame=requestAnimationFrame(tick);
    }
    function resume(){
      cancelAnimationFrame(frame);
      if(document.hidden||!draw)return;
      draw(elapsed);
      previous=performance.now();
      if(!motion.matches)frame=requestAnimationFrame(tick);
    }
    const resize=()=>{
      const w=element.clientWidth,h=element.clientHeight;
      if(!w||!h){draw=undefined;cancelAnimationFrame(frame);return;}
      const scale=Math.min(2,window.devicePixelRatio||1,4096/w);
      const width=Math.round(w*scale),height=Math.round(h*scale);
      if(draw&&element.width===width&&element.height===height)return;
      element.width=width;element.height=height;
      ctx.setTransform(width/w,0,0,height/h,0,0);
      draw=aurora(ctx,w,h);
      resume();
    };
    const observer=new ResizeObserver(resize);
    observer.observe(element);
    window.addEventListener('resize',resize);
    document.addEventListener('visibilitychange',resume);
    motion.addEventListener('change',resume);
    resize();
    return ()=>{
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize',resize);
      document.removeEventListener('visibilitychange',resume);
      motion.removeEventListener('change',resume);
    };
  },[]);
  return <canvas ref={ref} className="aurora-curtain" aria-hidden="true"/>;
}
