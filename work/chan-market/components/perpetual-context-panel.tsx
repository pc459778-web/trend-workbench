"use client";
import {useCallback,useEffect,useState} from 'react';
import {Activity,RefreshCw} from 'lucide-react';
import type {Interval} from '@/lib/market-types';
type Venue='Binance'|'OKX';
interface OiPoint {periodTime:number;oiUsd:number;timestampBasis:'candle_open'|'candle_close'|'unknown'}
interface FundingPoint {settlementTime:number;predictedRate:number|null;realizedRate:number|null}
interface FeedResult<T>{points:T[];limited:boolean;warnings:string[];source:string;period?:string;gapCount?:number;missingSlots?:number;coveragePct?:number|null;maxGapSeconds?:number}
interface Props{symbol:string;interval:Interval;disabled?:boolean}
function formatMoney(value:number){return value>=1e9?'$'+(value/1e9).toFixed(2)+'B':value>=1e6?'$'+(value/1e6).toFixed(2)+'M':'$'+value.toLocaleString(undefined,{maximumFractionDigits:0});}
function formatRate(value:number|null){return value===null?'—':(value*100).toFixed(4)+'%';}
function periodMapPlaceholder(interval:Interval){return interval==='1m'?'5m':interval==='1M'?'4h':interval==='1w'?'4h':interval==='1d'?'4h':interval==='1h'?'1h':interval==='4h'?'4h':interval;}
export default function PerpetualContextPanel({symbol,interval,disabled=false}:Props){
 const [venue,setVenue]=useState<Venue>('Binance');
 const [oi,setOi]=useState<FeedResult<OiPoint>|null>(null);
 const [funding,setFunding]=useState<FeedResult<FundingPoint>|null>(null);
 const [status,setStatus]=useState<'idle'|'loading'|'ready'|'unavailable'>('idle');
 const [error,setError]=useState('');
 const [revision,setRevision]=useState(0);
 const supported=/^[A-Z0-9]+USDT$/.test(symbol);
 const refresh=useCallback(async(signal:AbortSignal)=>{
  if(disabled||!supported){setOi(null);setFunding(null);setStatus('idle');return;}
  const instrumentId=venue==='Binance'?symbol:symbol.replace(/USDT$/,'-USDT-SWAP');
  const periodMap:Record<Interval,string>={'1m':'5m','5m':'5m','15m':'15m','30m':'30m','1h':venue==='Binance'?'1h':'1H','4h':venue==='Binance'?'4h':'4H','1d':venue==='Binance'?'4h':'4H','1w':venue==='Binance'?'4h':'4H','1M':venue==='Binance'?'4h':'4H'};
  setStatus('loading');setError('');setOi(null);setFunding(null);
  try{
   const query=new URLSearchParams({venue,instrumentId,period:periodMap[interval],limit:'100'});
   const fundingQuery=new URLSearchParams({venue,instrumentId,limit:'100'});
   const [oiResponse,fundingResponse]=await Promise.all([
    fetch('/api/perpetual/open-interest?'+query,{cache:'no-store',signal}),
    fetch('/api/perpetual/funding-history?'+fundingQuery,{cache:'no-store',signal})
   ]);
   if(!oiResponse.ok||!fundingResponse.ok)throw new Error('永续数据接口暂不可用');
   const [oiData,fundingData]=await Promise.all([oiResponse.json(),fundingResponse.json()]) as [FeedResult<OiPoint>,FeedResult<FundingPoint>];
   setOi(oiData);setFunding(fundingData);
   setStatus(oiData.points.length||fundingData.points.length?'ready':'unavailable');
   if(!oiData.points.length&&!fundingData.points.length)setError([...oiData.warnings,...fundingData.warnings].join('；')||'交易所暂未提供数据');
  }catch(error){
   if(!signal.aborted){setOi(null);setFunding(null);setStatus('unavailable');setError(error instanceof Error?error.message:'数据暂不可用');}
  }
 },[disabled,supported,symbol,venue,interval]);
 useEffect(()=>{const controller=new AbortController();void refresh(controller.signal);return()=>controller.abort();},[refresh,revision]);
 useEffect(()=>{if(disabled||!supported)return;const timer=window.setInterval(()=>setRevision(v=>v+1),60000);return()=>window.clearInterval(timer);},[disabled,supported]);
 const points=oi?.points??[],first=points[0],last=points.at(-1);
 const oiCoverageComplete=(oi?.gapCount??0)===0&&(oi?.coveragePct===null||oi?.coveragePct===undefined||oi.coveragePct>=99.9);
 const oiChange=oiCoverageComplete&&points.length>=2&&first&&last&&first.oiUsd>0?(last.oiUsd/first.oiUsd-1)*100:null;
 const latestFunding=funding?.points.at(-1);
 return <section className="perpetual-context-panel panel">
  <div className="perpetual-context-head"><span><Activity size={15}/><b>永续合约持仓与费率</b></span>
   <div><select aria-label="永续数据交易所" value={venue} onChange={e=>setVenue(e.target.value as Venue)} disabled={disabled||!supported}><option value="Binance">Binance</option><option value="OKX">OKX</option></select>
    <button type="button" onClick={()=>setRevision(v=>v+1)} disabled={disabled||!supported||status==='loading'} aria-label="刷新永续数据"><RefreshCw size={14}/></button></div>
  </div>
  {disabled||!supported?<p className="perpetual-context-note">仅在实时加密货币 USDT 交易对中读取公开永续数据；回放和导入数据不请求实时合约信息。</p>:<>
   <div className="perpetual-context-grid">
    <div><span>未平仓量 · USD · {venue} {oi?.period??periodMapPlaceholder(interval)}</span><strong>{last?formatMoney(last.oiUsd):'—'}</strong><small>{oiChange===null?(points.length<2?'样本不足':`存在 ${oi?.missingSlots??0} 个缺失周期，暂不计算变化率`):(oiChange>=0?'+':'')+oiChange.toFixed(2)+'% · '+points.length+' 个样本'}</small></div>
    <div><span>最近已结算资金费率</span><strong>{formatRate(latestFunding?.realizedRate??null)}</strong><small>预测/发布值：{formatRate(latestFunding?.predictedRate??null)}</small></div>
   </div>
   <div className="perpetual-context-footer"><span>{status==='loading'?'正在更新…':status==='ready'?'公开数据 · 只读':status==='unavailable'?'数据不可用':'等待请求'}</span><span>{last?new Date(last.periodTime*1000).toLocaleTimeString(undefined,{hour12:false}):''}</span></div>
   {error&&<p className="perpetual-context-note">{error}</p>}
   {oi?.warnings.map((warning,i)=><p className="perpetual-context-note" key={'oi-'+i}>{warning}</p>)}
   {funding?.warnings.map((warning,i)=><p className="perpetual-context-note" key={'funding-'+i}>{warning}</p>)}
   {venue==='OKX'&&<p className="perpetual-context-note">OKX 历史 OI 时间戳语义尚未确认，不参与价格/OI 对齐评分。</p>}
   {oi?.limited&&<p className="perpetual-context-note">已达到接口返回数量上限，历史窗口可能不完整。</p>}
   {oi&&oi.gapCount!==undefined&&oi.gapCount>0&&<p className="perpetual-context-note">OI 历史存在 {oi.gapCount} 处时间缺口，估算缺失 {oi.missingSlots??0} 个周期；不插值、不拼接变化率。</p>}
   <p className="perpetual-context-note">OI 是多空双方合计持仓存量，不能单独判断净多或净空；本面板不构成交易信号。</p>
  </>}
 </section>;
}
