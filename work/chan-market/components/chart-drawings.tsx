"use client";

import {useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {ChevronDown, Pencil, Undo2} from 'lucide-react';
import {useLanguage} from '@/lib/language';
import {drawingTools, type Mark, type Point, type Tool} from '@/lib/chart-drawing-model';

const allTools=Object.keys(drawingTools) as Tool[];
const sessionMarks=new Map<string,string>();
const changeEvent='workbench-drawings-changed';
const validPoint=(p:unknown):p is Point=>!!p&&typeof p==='object'&&'time' in p&&Number.isSafeInteger(p.time)
  &&'price' in p&&Number.isFinite(p.price)&&(!('barOffset' in p)||Number.isFinite(p.barOffset));

function read(key:string) {
  if(sessionMarks.has(key))return sessionMarks.get(key)!;
  try{return localStorage.getItem(key)||'[]';}catch{return '[]';}
}
type DrawingFile={marks:Mark[];migratedFrom:string[]};
function decode(raw:string):DrawingFile {
  try {
    const parsed=JSON.parse(raw);
    const items=Array.isArray(parsed)?parsed:parsed?.marks;
    const migratedFrom:string[]=Array.isArray(parsed?.migratedFrom)?parsed.migratedFrom.filter((x:unknown)=>typeof x==='string'):[];
    if(!Array.isArray(items))return {marks:[],migratedFrom};
    const marks=items.filter((m):m is Mark=>{
      if(!m||typeof m.id!=='string'||!Object.hasOwn(drawingTools,m.tool)||!validPoint(m.start))return false;
      const count=drawingTools[m.tool as Tool].points;
      return (count<2||validPoint(m.end))&&(count<3||validPoint(m.third));
    });
    return {marks,migratedFrom};
  }catch{return {marks:[],migratedFrom:[]};}
}
function subscribe(listener:()=>void) {
  window.addEventListener('storage',listener);
  window.addEventListener(changeEvent,listener);
  return ()=>{window.removeEventListener('storage',listener);window.removeEventListener(changeEvent,listener);};
}
function save(key:string,file:DrawingFile) {
  const raw=JSON.stringify(file);
  try{localStorage.setItem(key,raw);sessionMarks.delete(key);}
  catch{sessionMarks.set(key,raw);}
  window.dispatchEvent(new Event(changeEvent));
}
function update(key:string,change:(marks:Mark[])=>Mark[]) {
  const file=decode(read(key));
  save(key,{...file,marks:change(file.marks)});
}
type Draft={key:string;tool:Tool;anchors:Point[];retry?:'other-bar'|'other-point'};

export function useChartDrawings(scope:string,legacyScope?:string) {
  const prefix='trend-chart-drawings-v1:';
  const key=prefix+scope;
  const raw=useSyncExternalStore(subscribe,()=>read(key),()=>'[]');
  const marks=useMemo(()=>decode(raw).marks,[raw]);
  useEffect(()=>{
    if(!legacyScope||scope===legacyScope)return;
    const file=decode(read(key));
    if(file.migratedFrom.includes(legacyScope))return;
    const previous=decode(read(prefix+legacyScope)).marks;
    if(!previous.length)return;
    // Keep the import receipt and its marks in a single write. Removing an
    // imported drawing later must not restore it on the next feed switch.
    const savedIds=new Set(file.marks.map(mark=>mark.id));
    save(key,{marks:[...file.marks,...previous.filter(mark=>!savedIds.has(mark.id))],migratedFrom:[...file.migratedFrom,legacyScope]});
  },[key,legacyScope,scope]);
  const [draft,setDraft]=useState<Draft|null>(null);
  const editing=draft?.key===key?draft:null;
  const cancel=useCallback(()=>setDraft(null),[]);
  const choose=useCallback((tool:Tool)=>setDraft({key,tool,anchors:[]}),[key]);

  function placeMany(points:Point[]) {
    if(!editing)return;
    const {tool}=editing;
    const needed=drawingTools[tool].points;
    const anchors=[...editing.anchors];
    let retry:Draft['retry'];
    for(const point of points){
      if(!validPoint(point))continue;
      const last=anchors.at(-1);
      if(last && last.time===point.time){
        const offsetDelta=Math.abs((last.barOffset??0)-(point.barOffset??0));
        if(tool==='regress' && Math.round(last.barOffset??0)===Math.round(point.barOffset??0)){
          retry='other-bar';
          continue;
        }
        if(offsetDelta<1e-7 && (last.price===point.price || (anchors.length===1 && drawingTools[tool].group==='channel'))){
          retry='other-point';
          continue;
        }
      }
      retry=undefined;
      anchors.push(point);
      if(anchors.length===needed){
        const mark:Mark={id:crypto.randomUUID(),tool,start:anchors[0],end:anchors[1],third:anchors[2]};
        update(key,items=>[...items,mark]);
        setDraft({key,tool,anchors:[]});
        return;
      }
    }
    setDraft({key,tool,anchors,retry});
  }
  function undo(){
    if(editing?.anchors.length){setDraft({...editing,anchors:editing.anchors.slice(0,-1),retry:undefined});return;}
    update(key,items=>items.slice(0,-1));
  }
  function updateMark(id:string,change:Partial<Pick<Mark,'start'|'end'|'third'>>) {
    if(!Object.values(change).every(validPoint))return;
    update(key,items=>items.map(mark=>mark.id===id?{...mark,...change}:mark));
  }
  function removeMark(id:string){update(key,items=>items.filter(mark=>mark.id!==id));}
  return {key,marks,editing,place:(point:Point)=>placeMany([point]),placeMany,choose,cancel,undo,updateMark,removeMark};
}
type Editor=ReturnType<typeof useChartDrawings>;
type MenuPosition={left:number;top:number;maxHeight:number;width:number};
const groups=['line','channel','measure'] as const;

export function DrawingToolbar({editor,disabled=false}:{editor:Editor;disabled?:boolean}){
  const {t}=useLanguage();
  const id=useId();
  const trigger=useRef<HTMLButtonElement>(null),menu=useRef<HTMLDivElement>(null);
  const [openedFor,setOpenedFor]=useState<string|null>(null);
  const [position,setPosition]=useState<MenuPosition>({top:0,left:0,maxHeight:0,width:0});
  const open=openedFor===editor.key&&!disabled;
  const {choose,cancel,editing}=editor;
  const selected=editing?.tool;
  const close=useCallback((focus=false)=>{
    setOpenedFor(null);
    if(focus)trigger.current?.focus({preventScroll:true});
  },[]);

  useLayoutEffect(()=>{
    if(!open||!trigger.current)return;
    const locate=()=>{
      const rect=trigger.current!.getBoundingClientRect();
      const width=Math.min(244,window.innerWidth-16);
      const left=Math.max(8,Math.min(rect.right-width,window.innerWidth-width-8));
      const below=window.innerHeight-rect.bottom-12,above=rect.top-12;
      const dropUp=below<200&&above>below;
      const maxHeight=Math.min(640,Math.max(60,dropUp?above:below));
      const height=Math.min(menu.current?.scrollHeight??maxHeight,maxHeight);
      setPosition({left,top:dropUp?rect.top-5-height:rect.bottom+5,width,maxHeight});
    };
    locate();
    const resize=new ResizeObserver(locate);
    resize.observe(trigger.current);
    window.addEventListener('resize',locate);
    window.addEventListener('scroll',locate,true);
    return ()=>{resize.disconnect();window.removeEventListener('resize',locate);window.removeEventListener('scroll',locate,true);};
  },[open]);

  useEffect(()=>{
    if(!open)return;
    const active=menu.current?.querySelector<HTMLButtonElement>('[aria-checked=true], [role=menuitemradio]');
    const checked=menu.current?.querySelector<HTMLButtonElement>('[aria-checked=true]');
    (checked??active)?.focus({preventScroll:true});
    function outside(event:Event){
      if(event.target instanceof Node && !menu.current?.contains(event.target) && !trigger.current?.contains(event.target))close();
    }
    document.addEventListener('pointerdown',outside,true);
    document.addEventListener('focusin',outside,true);
    return ()=>{document.removeEventListener('pointerdown',outside,true);document.removeEventListener('focusin',outside,true);};
  },[open,close]);

  useEffect(()=>{
    if(disabled)return;
    function handle(event:KeyboardEvent){
      if(event.defaultPrevented||document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]'))return;
      if(event.target instanceof Element&&event.target.closest('input,textarea,select,[contenteditable="true"]'))return;
      if(event.key==='Escape'&&(open||selected)){
        event.preventDefault();event.stopPropagation();
        if(open)close(true);else cancel();
        return;
      }
      if(event.altKey&&!event.ctrlKey&&!event.shiftKey&&!event.metaKey){
        const shortcut='Alt+'+event.key.toUpperCase();
        const tool=allTools.find(item=>drawingTools[item].shortcut===shortcut);
        if(tool){event.preventDefault();if(!event.repeat){choose(tool);close();}}
      }
    }
    window.addEventListener('keydown',handle,true);
    return ()=>window.removeEventListener('keydown',handle,true);
  },[disabled,open,selected,choose,cancel,close]);

  const count=selected?drawingTools[selected].points:0;
  const taken=editing?.anchors.length??0;
  let hint='';
  if(selected){
    if(editing?.retry==='other-bar')hint=t('请选择另一根 K 线','Choose a different candle');
    else if(editing?.retry==='other-point')hint=t('请选择另一位置','Choose another point');
    else if(count===1)hint=t('点击主图定位','Click on the price chart');
    else if(!taken)hint=t('点击起点','Click the start point');
    else if(taken===1&&count===3)hint=t('点击基线终点','Click the baseline end');
    else if(taken===2)hint=t('点击确定通道宽度','Click to set the channel width');
    else hint=t('点击终点','Click the end point');
  }
  const pick=(tool:Tool)=>{choose(tool);close(true);};
  const undoable=!!taken||editor.marks.length>0;
  function navigate(event:React.KeyboardEvent<HTMLDivElement>){
    const items=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    const index=items.indexOf(document.activeElement as HTMLButtonElement);
    let next;
    switch(event.key){
      case 'ArrowDown':next=(index+1)%items.length;break;
      case 'ArrowUp':next=(index-1+items.length)%items.length;break;
      case 'Home':next=0;break;
      case 'End':next=items.length-1;break;
      case 'Tab':close(true);return;
      default:return;
    }
    event.preventDefault();items[next]?.focus();
  }
  const undoLabel=t('撤销上一笔','Undo last drawing');
  return <div className="draw-controls">
    <button ref={trigger} type="button" className="draw-picker" aria-haspopup="menu" aria-expanded={open}
      aria-controls={open?id:undefined} data-active={selected?true:undefined} disabled={disabled}
      aria-label={t('画线工具','Drawing tools')} title={disabled?t('等待 K 线数据','Waiting for chart data'):t('选择画线工具','Choose a drawing tool')}
      onClick={()=>open?close():setOpenedFor(editor.key)}
      onKeyDown={event=>{if(event.key==='ArrowDown'){event.preventDefault();setOpenedFor(editor.key);}}}>
      <Pencil size={14} aria-hidden="true"/>{selected?t(...drawingTools[selected].label):t('画线','Draw')}<ChevronDown size={13} aria-hidden="true"/>
    </button>
    {editing&&<><button type="button" className="draw-exit" onClick={()=>{close();cancel();}} title={t('退出画线 (Esc)','Exit drawing (Esc)')}>{t('退出','Exit')}</button>
      <small className="draw-hint" role="status">{hint}</small></>}
    {open&&createPortal(<div className="draw-dropdown" id={id} role="menu" aria-label={t('画线工具','Drawing tools')}
      ref={menu} onKeyDown={navigate} style={position}>
      {groups.map(group=><div role="group" key={group} aria-label={group==='line'?t('线条','Lines'):group==='channel'?t('通道','Channels'):t('矩形与测量','Zones and measurements')}>
        {group!=='line'&&<div className="draw-group-title" aria-hidden="true">{group==='channel'?t('通道','Channels'):t('矩形与测量','Zones and measurements')}</div>}
        {allTools.filter(tool=>drawingTools[tool].group===group).map(tool=><button type="button" role="menuitemradio"
          key={tool} data-tool={tool} tabIndex={-1} aria-label={t(...drawingTools[tool].label)}
          aria-checked={tool===selected} onClick={()=>pick(tool)}>
          <span>{t(...drawingTools[tool].label)}</span>{drawingTools[tool].shortcut&&<kbd>{drawingTools[tool].shortcut}</kbd>}
        </button>)}
      </div>)}
      <button className="draw-undo" type="button" role="menuitem" tabIndex={-1} disabled={!undoable} onClick={()=>{editor.undo();close(true);}}>
        <span><Undo2 size={14} aria-hidden="true"/>{taken?t('撤销上一点','Undo last point'):undoLabel}</span></button>
    </div>,document.fullscreenElement??document.body)}
  </div>;
}
