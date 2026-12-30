import {createAveDatafeed, SUPPORTED_RESOLUTIONS} from './token-chart-datafeed.mjs';
import {aveBubbleUrl} from './ave-referral.mjs';

const text = (zh, en) => document.documentElement.lang.startsWith('zh') ? zh : en;
const number = n => Number.isFinite(n) ? n.toLocaleString(undefined, {maximumSignificantDigits: 6}) : '—';
const addressOK = (chain, address) => chain === 'sol' ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address) : /^0x[0-9a-f]{40}$/i.test(address);
const stamp = t => new Date(t).toLocaleString(undefined, {month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit', timeZone:'Asia/Shanghai'});
const dialog = document.createElement('dialog');
dialog.id = 'tokenChartDialog';
dialog.setAttribute('aria-labelledby','tokenChartTitle');
dialog.innerHTML = `<header><div><h2 id="tokenChartTitle"></h2><small id="tokenChartAddress"></small></div>
<button id="tokenChartClose" type="button" aria-label="Close">×</button></header>
<p id="marketSummary"></p><nav id="chartTabs"><button type="button" id="tokenChartKlineTab"></button>
<button type="button" id="tokenChartBubbleTab"></button></nav>
<section id="chartPanel"><div id="chartTools"><select id="chartPeriod" aria-label="K-line interval"></select><button type="button" id="olderBars"></button>
<button type="button" id="chartLatest"></button><button type="button" id="retryBars"></button></div>
<output id="chartStatus"></output><output id="chartLegend"></output><canvas id="radarCandles" tabindex="0" aria-label="K-line chart"></canvas></section>
<section id="holderPanel" hidden><p id="holderState"></p><div id="holderRows"></div>
<a id="officialBubbles" rel="noopener noreferrer" target="_blank"></a></section>`;
document.body.append(dialog);
const el = id => dialog.querySelector('#'+id);
const canvas = el('radarCandles');
let token, feed, run, rows=[], resolution=1, end=0, span=85, hover=null;
let loading=false, exhausted=false, source='', holderAbort;
function labels() {
  el('tokenChartKlineTab').textContent=text('K 线','Candles');
  el('tokenChartBubbleTab').textContent=text('持仓分布','Holder distribution');
  el('retryBars').textContent=text('刷新','Refresh');
  el('olderBars').textContent=text('更早行情','Older candles');
  el('chartLatest').textContent=text('最新','Latest');
  el('officialBubbles').textContent=text('在 AVE 查看持仓气泡图 ↗','View AVE holder bubbles ↗');
  el('chartPeriod').replaceChildren(...SUPPORTED_RESOLUTIONS.map(v=>new Option(v+text(' 分钟',' min'),v)));
}
function setTab(holders) {
  el('chartPanel').hidden=holders;
  el('holderPanel').hidden=!holders;
  el('tokenChartKlineTab').setAttribute('aria-pressed',String(!holders));
  el('tokenChartBubbleTab').setAttribute('aria-pressed',String(holders));
  if(!holders)draw();
}
function setLegend(bar) {
  el('chartLegend').textContent=bar ? [stamp(bar.time)+' 北京',text('开 ','O ')+number(bar.open),text('高 ','H ')+number(bar.high),
    text('低 ','L ')+number(bar.low),text('收 ','C ')+number(bar.close),text('量 ','V ')+number(bar.volume),source].join('   ') : '';
}
function draw() {
  if(!dialog.open || el('chartPanel').hidden)return;
  const width=canvas.clientWidth,height=canvas.clientHeight;
  if(width<1||height<1)return;
  const ratio=Math.min(3,window.devicePixelRatio||1);
  canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);
  const ctx=canvas.getContext('2d');
  ctx.scale(ratio,ratio);
  const bars=rows.slice(Math.max(0,end-span),end);
  if(!bars.length){setLegend(null);return;}
  const left=8,right=Math.max(32,width-84),top=15,bottom=height*.76;
  const max=Math.max(...bars.map(b=>b.high)), min=Math.min(...bars.map(b=>b.low));
  const margin=Math.max((max-min)*.04,Math.abs(max)*.0001);
  const y=price=>bottom-(price-min+margin)/(max-min+2*margin)*(bottom-top);
  const step=(right-left)/bars.length;
  ctx.font='12px system-ui';ctx.lineWidth=1;
  for(let i=0;i<=4;i++){const p=min+(max-min)*i/4,yy=y(p);ctx.strokeStyle='#233943';ctx.beginPath();ctx.moveTo(left,yy);ctx.lineTo(right,yy);ctx.stroke();ctx.fillStyle='#a6bbb8';ctx.fillText(number(p),right+4,yy+4);}
  const vmax=Math.max(...bars.map(b=>b.volume),1e-12),barWidth=Math.max(1,step*.67);
  bars.forEach((b,i)=>{
    const x=left+(i+.5)*step, color=b.close>=b.open?'#48d5a3':'#f77686';
    ctx.strokeStyle=color;ctx.fillStyle=color;ctx.beginPath();ctx.moveTo(x,y(b.high));ctx.lineTo(x,y(b.low));ctx.stroke();
    ctx.fillRect(x-barWidth/2,Math.min(y(b.open),y(b.close)),barWidth,Math.max(1,Math.abs(y(b.open)-y(b.close))));
    const h=b.volume/vmax*(height*.17);ctx.globalAlpha=.55;ctx.fillRect(x-barWidth/2,height-24-h,barWidth,h);ctx.globalAlpha=1;
  });
  ctx.fillStyle='#a6bbb8';ctx.textAlign='left';ctx.fillText(stamp(bars[0].time),left,height-7);
  if(width>340){ctx.textAlign='right';ctx.fillText(stamp(bars.at(-1).time),right,height-7);ctx.textAlign='left';}
  if(hover!==null && hover>=left && hover<right){const index=Math.min(bars.length-1,Math.floor((hover-left)/step));
    ctx.strokeStyle='#9ab0bc';ctx.setLineDash([3,4]);ctx.beginPath();ctx.moveTo(hover,top);ctx.lineTo(hover,height-24);ctx.stroke();setLegend(bars[index]);
  } else setLegend(bars.at(-1));
}
function updateControls(){
  el('olderBars').disabled=loading||exhausted||rows.length===0;
  el('retryBars').disabled=loading;
}
function read(older=false) {
  if(!feed || loading || older&&(!rows.length||exhausted))return;
  const active=feed, oldEnd=end;
  loading=true;updateControls();
  el('chartStatus').textContent=text('正在读取 K 线…','Loading candles…');
  const to=older?rows[0].time/1000:Date.now()/1000;
  active.getBars(null,String(resolution),{to,countBack:180,firstDataRequest:!older},(data,{noData})=>{
    if(feed!==active)return;
    if(older){
      const earlier=data.filter(b=>b.time<rows[0].time); rows=earlier.concat(rows);
      end=earlier.length?Math.min(rows.length,Math.max(span,earlier.length)):oldEnd;
      exhausted=noData||earlier.length===0;
    }else{
      rows=data;end=rows.length;exhausted=noData;
      active.subscribeBars(null,String(resolution),bar=>{
        if(feed!==active)return;
        const following=end===rows.length;
        if(rows.length&&rows.at(-1).time===bar.time)rows[rows.length-1]=bar;
        else if(!rows.length||rows.at(-1).time<bar.time)rows.push(bar);
        if(following)end=rows.length;
        draw();
      },'token');
    }
    loading=false;updateControls();draw();
    el('chartStatus').textContent=rows.length?'':text('此周期暂无成交 K 线。','No candles in this interval.');
  },()=>{ if(feed===active){loading=false;updateControls();} });
}
function startChart(){
  feed?.destroy(); rows=[];end=0;loading=false;exhausted=false;source='';draw();
  const owner=token;
  const active=createAveDatafeed(owner,{isActive:()=>dialog.open&&token===owner&&feed===active,onStatus:status=>{
    if(feed!==active)return;
    if(status.source){source=status.source;draw();}
    if(status.state==='error'){
      const reason={
        credentials:text('请先连接 AVE 行情凭证。','Connect AVE market data first.'),
        permission:text('AVE 账户缺少 K 线权限。','Candle access is unavailable on this AVE account.'),
        budget:text('本轮行情额度已用完。','Data request budget exhausted.'),
        source:text('行情来源已切换，请刷新。','Source changed. Refresh the chart.'),
      }[status.reason] || text('暂时无法读取行情，请稍后刷新。','Market data unavailable. Refresh to retry.');
      el('chartStatus').textContent=reason;
    }
  }});
  feed=active;read();
}
function openChart(button){
  if(window.radarServiceOffline)return;
  const {chain,ca:address,symbol}=button.dataset;
  if(!addressOK(chain,address||''))return;
  token={chain,address,symbol};run=(run||0)+1;
  labels();el('tokenChartTitle').textContent=(symbol||'Token')+' · '+chain.toUpperCase();
  el('tokenChartAddress').textContent=address;
  const keys=[['marketCap',text('市值','Market cap')],['liquidity',text('流动性','Liquidity')],['volume5m',text('5分钟量','5m volume')],['holders',text('持有人','Holders')]];
  el('marketSummary').textContent=keys.filter(([k])=>button.dataset[k]&&Number.isFinite(Number(button.dataset[k])))
    .map(([k,label])=>label+' '+number(Number(button.dataset[k]))).join('  ·  ');
  el('officialBubbles').href=aveBubbleUrl(chain,address,text('zh-cn','en'));
  holderAbort?.abort();holderAbort=null;el('holderRows').replaceChildren();
  resolution=1;span=85;hover=null;
  if(!dialog.open)dialog.showModal();setTab(false);startChart();
}
async function readHolders(){
  setTab(true);
  if(holderAbort)return;
  const controller=new AbortController();holderAbort=controller;
  const current=run,{chain,address}=token;
  el('holderState').textContent=text('正在读取持仓分布…','Loading holder distribution…');
  try{
    for(let i=0;i<24;i++){
      const resp=await fetch('/api/token-chart',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({chain,address,interval:resolution,includeHolders:true}),signal:AbortSignal.any([controller.signal,AbortSignal.timeout(6000)])});
      if(!resp.ok)throw Error();
      const body=await resp.json();
      if(current!==run||!dialog.open)return;
      if(body.chain!==chain||(chain==='sol'?body.address!==address:body.address?.toLowerCase()!==address.toLowerCase()))throw Error();
      const result=body.holders;
      if(result?.state==='ready'&&Array.isArray(result.data?.rows)){
        const entries=result.data.rows.filter(r=>addressOK(chain,r.address)&&Number.isFinite(r.ratio)&&r.ratio>=0&&r.ratio<=1);
        entries.sort((a,b)=>b.ratio-a.ratio);
        el('holderState').textContent=entries.length?text('前排地址持仓占比','Top address ownership'):text('暂无持仓分布数据。','No holder data available.');
        el('holderRows').replaceChildren(...entries.map(row=>{
          const item=document.createElement('div'),name=document.createElement('span'),share=document.createElement('b'),meter=document.createElement('meter');
          name.textContent=(row.label?row.label+' · ':'')+row.address;share.textContent=number(row.ratio*100)+'%';
          meter.min=0;meter.max=1;meter.value=row.ratio;meter.setAttribute('aria-label',share.textContent);
          item.append(name,meter,share);return item;
        }));
        return;
      }
      if(!['waiting','loading'].includes(result?.state)||result.retryAt>Date.now())throw Error();
      await new Promise(resolve=>setTimeout(resolve,1500));
      if(controller.signal.aborted||run!==current)return;
    }
    throw Error();
  }catch{
    if(controller.signal.aborted||run!==current)return;
    holderAbort=null;
    el('holderState').textContent=text('暂时无法读取持仓分布，可再次点击重试。','Holder data unavailable. Select the tab to retry.');
  }
}
function move(delta) {
  end=Math.min(rows.length, Math.max(Math.min(span,rows.length), end+delta));
  draw();
}
let drag;
canvas.addEventListener('wheel',e=>{
  e.preventDefault();span=Math.max(15,Math.min(700,Math.round(span*(e.deltaY>0?1.25:.8))));move(0);
},{passive:false});
canvas.addEventListener('pointerdown',e=>{drag={x:e.clientX,end};canvas.setPointerCapture(e.pointerId);});
canvas.addEventListener('pointermove',e=>{
  hover=e.clientX-canvas.getBoundingClientRect().left;
  if(drag){end=drag.end;move(Math.round((drag.x-e.clientX)*span/Math.max(1,canvas.clientWidth-90)));}
  else draw();
});
canvas.addEventListener('lostpointercapture',()=>{drag=null;});
canvas.addEventListener('pointerleave',()=>{hover=null;draw();});
canvas.addEventListener('keydown',e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();move(e.key==='ArrowLeft'?-10:10);}});
el('olderBars').onclick=()=>read(true);el('retryBars').onclick=startChart;
el('chartLatest').onclick=()=>{end=rows.length;draw();};
el('chartPeriod').onchange=()=>{resolution=Number(el('chartPeriod').value);startChart();};
el('tokenChartKlineTab').onclick=()=>setTab(false);el('tokenChartBubbleTab').onclick=readHolders;
el('tokenChartClose').onclick=()=>dialog.close();
dialog.addEventListener('close',()=>{run++;holderAbort?.abort();holderAbort=null;feed?.destroy();feed=null;token=null;rows=[];});
new ResizeObserver(draw).observe(canvas);
document.addEventListener('click',e=>{const button=e.target.closest('[data-token-chart]');if(button&&!button.disabled)openChart(button);});
window.addEventListener('radar-service-unavailable',()=>{if(dialog.open)dialog.close();});
