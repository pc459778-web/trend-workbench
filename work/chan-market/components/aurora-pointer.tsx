'use client';

import {useEffect, useRef} from 'react';

const interactive='.market-menu button,.sidebar-tabs button,.watch-row,.add-symbol,.meme-radar-button';

// A single transparent layer follows the native hit target. No React state is
// updated while the pointer moves, and no animation loop runs when it rests.
export default function AuroraPointer(){
  const ref=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const canvas=ref.current;
    const rail=canvas?.parentElement;
    const ctx=canvas?.getContext('2d');
    if(!canvas||!rail||!ctx)return;
    const motion=matchMedia('(prefers-reduced-motion: reduce)');
    const sparks:{x:number;y:number;vx:number;vy:number;color:string;born:number}[]=[];
    let frame=0,scaleX=1,scaleY=1;
    let target:HTMLElement|null=null;
    let localX=0,localY=0;
    let tint='',serial=0;
    // WebView can restore the backing store with an identity transform.
    // Clear in physical pixels and reestablish the mapping on every frame.
    const erase=()=>{
      ctx.resetTransform();
      ctx.clearRect(0,0,canvas.width,canvas.height);
    };
    const paint=(now:number)=>{
      erase();
      ctx.setTransform(scaleX,0,0,scaleY,0,0);
      for(let i=sparks.length-1;i>=0;i--){
        const p=sparks[i],age=Math.max(0,now-p.born);
        if(age>=450){sparks.splice(i,1);continue;}
        const weight=1-age/450;
        ctx.globalAlpha=weight*.95;
        ctx.fillStyle=p.color;
        ctx.fillRect(p.x+p.vx*age,p.y+p.vy*age,1+weight*2,1.2);
      }
      ctx.globalAlpha=1;
      frame=sparks.length?requestAnimationFrame(paint):0;
    };
    const reset=()=>{
      target?.style.removeProperty('--light-x');
      target?.style.removeProperty('--light-y');
      target=null;
      cancelAnimationFrame(frame);frame=0;sparks.length=0;
      erase();
    };
    const align=()=>{
      reset();
      canvas.style.transform='translate('+rail.scrollLeft+'px,'+rail.scrollTop+'px)';
    };
    const fit=(bounds:DOMRect)=>{
      const dpr=Math.min(2,devicePixelRatio||1);
      const width=Math.round(bounds.width*dpr),height=Math.round(bounds.height*dpr);
      if(!width||!height)return false;
      if(canvas.width!==width||canvas.height!==height){
        reset();
        canvas.width=width;canvas.height=height;
      }
      scaleX=width/bounds.width;scaleY=height/bounds.height;
      return true;
    };
    const move=(event:PointerEvent)=>{
      if(motion.matches||event.pointerType==='touch'||document.hidden)return;
      const row=event.target instanceof Element?event.target.closest<HTMLElement>(interactive):null;
      if(!row){if(target)reset();return;}
      const bounds=canvas.getBoundingClientRect();
      if(!fit(bounds))return;
      const enter=row!==target;
      const rect=row.getBoundingClientRect();
      const x=event.clientX-rect.left,y=event.clientY-rect.top;
      if(!rect.width||!rect.height)return;
      if(enter){
        if(target)reset();
        target=row;
        tint=getComputedStyle(row).getPropertyValue('--tool').trim()||'#5defff';
      }
      row.style.setProperty('--light-x',row.offsetWidth*x/rect.width+'px');
      row.style.setProperty('--light-y',row.offsetHeight*y/rect.height+'px');
      if(!enter&&Math.hypot(x-localX,y-localY)<3)return;
      localX=x;localY=y;
      const born=performance.now();
      for(let n=0;n<(enter?12:2);n++){
        const a=serial++*2.4;
        const speed=.025+(serial%5)*.014;
        sparks.push({x:event.clientX-bounds.left,y:event.clientY-bounds.top,
          vx:Math.cos(a)*speed*1.65,vy:Math.sin(a)*speed,color:serial%4?tint:'#eaffff',born});
      }
      if(sparks.length>60)sparks.splice(0,sparks.length-60);
      if(!frame)frame=requestAnimationFrame(paint);
    };
    const resize=new ResizeObserver(align);
    resize.observe(rail);align();
    rail.addEventListener('pointermove',move,{passive:true});
    rail.addEventListener('pointerleave',reset);
    rail.addEventListener('pointercancel',reset);
    rail.addEventListener('scroll',align,true);
    window.addEventListener('blur',reset);
    window.addEventListener('resize',align);
    canvas.addEventListener('contextrestored',reset);
    document.addEventListener('visibilitychange',reset);
    motion.addEventListener('change',reset);
    return ()=>{
      resize.disconnect();reset();
      rail.removeEventListener('pointermove',move);
      rail.removeEventListener('pointerleave',reset);
      rail.removeEventListener('pointercancel',reset);
      rail.removeEventListener('scroll',align,true);
      window.removeEventListener('blur',reset);
      window.removeEventListener('resize',align);
      canvas.removeEventListener('contextrestored',reset);
      document.removeEventListener('visibilitychange',reset);
      motion.removeEventListener('change',reset);
    };
  },[]);
  return <canvas className="aurora-pointer" aria-hidden="true" ref={ref}/>;
}
