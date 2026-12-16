"use client";
import {useCallback,useEffect,useState} from 'react';
import {Activity,RefreshCw} from 'lucide-react';
import type {Interval} from '@/lib/market-types';
import {evaluateLongShortCrowding} from '@/lib/perpetual-long-short-crowding';
import {evaluateOiRatioRelation} from '@/lib/perpetual-oi-ratio-relation';
type Venue='Binance'|'OKX';
interface OiPoint {venue:Venue;instrumentId:string;periodTime:number;oiUsd:number;timestampBasis:'candle_open'|'candle_close'|'unknown'}
interface FundingPoint {settlementTime:number;predictedRate:number|null;realizedRate:number|null}
interface LongShortPoint {venue:Venue;instrumentId:string;timestampBasis:'period_end'|'unknown';periodTime:number;series:'global-accounts'|'top-accounts'|'top-positions';ratio:number;longShare:number|null;shortShare:number|null;shareBasis:'exchange_reported'|'derived_from_ratio'|'unavailable'}
interface FeedResult<T>{points:T[];limited:boolean;warnings:string[];source:string;series?:LongShortPoint['series'];period?:string;expectedIntervalSeconds?:number;gapCount?:number;missingSlots?:number;coveragePct?:number|null;maxGapSeconds?:number;latestAgeSeconds?:number|null;stale?:boolean}
interface Props{symbol:string;interval:Interval;disabled?:boolean}
function formatMoney(value:number){return value>=1e9?'$'+(value/1e9).toFixed(2)+'B':value>=1e6?'$'+(value/1e6).toFixed(2)+'M':'$'+value.toLocaleString(undefined,{maximumFractionDigits:0});}
function formatRate(value:number|null){return value===null?'—':(value*100).toFixed(4)+'%';}
export default function PerpetualContextPanel({symbol,interval,disabled=false}:Props){
 const [venue,setVenue]=useState<Venue>('Binance');
 const [oi,setOi]=useState<FeedResult<OiPoint>|null>(null);
 const [funding,setFunding]=useState<FeedResult<FundingPoint>|null>(null);
 const [ratios,setRatios]=useState<FeedResult<LongShortPoint>[]>([]);
 const [status,setStatus]=useState<'idle'|'loading'|'ready'|'unavailable'>('idle');
 const [error,setError]=useState('');
 const [revision,setRevision]=useState(0);
 const supported=/^[A-Z0-9]+USDT$/.test(symbol);
 const refresh=useCallback(async(signal:AbortSignal)=>{
  if(disabled||!supported){setOi(null);setFunding(null);setRatios([]);setStatus('idle');return;}
  const instrumentId=venue==='Binance'?symbol:symbol.replace(/USDT$/,'-USDT-SWAP');
  const periodMap:Record<Interval,string>={'1m':'5m','5m':'5m','15m':'15m','30m':'30m','1h':venue==='Binance'?'1h':'1H','4h':venue==='Binance'?'4h':'4H','1d':venue==='Binance'?'4h':'4H','1w':venue==='Binance'?'4h':'4H','1M':venue==='Binance'?'4h':'4H'};
  setStatus('loading');setError('');setOi(null);setFunding(null);setRatios([]);
  try{
   const query=new URLSearchParams({venue,instrumentId,period:periodMap[interval],limit:'100'});
   const fundingQuery=new URLSearchParams({venue,instrumentId,limit:'100'});
   const ratioSeries=venue==='OKX'?['global-accounts','top-accounts','top-positions'] as const:['global-accounts'] as const;
   const ratioRequests=ratioSeries.map(series=>{
    const params=new URLSearchParams({venue,instrumentId,period:periodMap[interval],limit:'100',series});
    return fetch('/api/perpetual/long-short-ratio?'+params,{cache:'no-store',signal});
   });
   const [oiResponse,fundingResponse,...ratioResponses]=await Promise.all([
    fetch('/api/perpetual/open-interest?'+query,{cache:'no-store',signal}),
    fetch('/api/perpetual/funding-history?'+fundingQuery,{cache:'no-store',signal}),
    ...ratioRequests
   ]);
   if(!oiResponse.ok||!fundingResponse.ok||ratioResponses.some(response=>!response.ok))throw new Error('永续数据接口暂不可用');
   const [oiData,fundingData,...ratioData]=await Promise.all([oiResponse.json(),fundingResponse.json(),...ratioResponses.map(response=>response.json())]) as [FeedResult<OiPoint>,FeedResult<FundingPoint>,...FeedResult<LongShortPoint>[]];
   setOi(oiData);setFunding(fundingData);setRatios(ratioData);
   setStatus(oiData.points.length||fundingData.points.length||ratioData.some(item=>item.points.length)?'ready':'unavailable');
   if(!oiData.points.length&&!fundingData.points.length&&!ratioData.some(item=>item.points.length))setError([...oiData.warnings,...fundingData.warnings,...ratioData.flatMap(item=>item.warnings)].join('；')||'交易所暂未提供数据');
  }catch(error){
   if(!signal.aborted){setOi(null);setFunding(null);setRatios([]);setStatus('unavailable');setError(error instanceof Error?error.message:'数据暂不可用');}
  }
 },[disabled,supported,symbol,venue,interval]);
 useEffect(()=>{const controller=new AbortController();void refresh(controller.signal);return()=>controller.abort();},[refresh,revision]);
 useEffect(()=>{if(disabled||!supported)return;const timer=window.setInterval(()=>setRevision(v=>v+1),60000);return()=>window.clearInterval(timer);},[disabled,supported]);
 const points=oi?.points??[],first=points[0],last=points.at(-1);
 const oiCoverageComplete=(oi?.gapCount??0)===0&&(oi?.coveragePct===null||oi?.coveragePct===undefined||oi.coveragePct>=99.9);
 const oiChange=oiCoverageComplete&&points.length>=6&&first&&last&&first.oiUsd>0?(last.oiUsd/first.oiUsd-1)*100:null;
 const latestFunding=funding?.points.at(-1);
 const ratioLabels:Record<LongShortPoint['series'],string>={'global-accounts':'全市场账户多空比','top-accounts':'大户账户多空比','top-positions':'大户持仓多空比'}; const globalRatio=ratios.find(result=>result.series==='global-accounts');
 const oiRatioRelation=evaluateOiRatioRelation(points,globalRatio?.points??[],{
  venue,instrumentId:venue==='Binance'?symbol:symbol.replace(/USDT$/,'-USDT-SWAP'),series:'global-accounts',
  asOf:Math.floor(Date.now()/1000),expectedIntervalSeconds:oi?.expectedIntervalSeconds??globalRatio?.expectedIntervalSeconds??300,
  latestRatioAgeSeconds:globalRatio?.latestAgeSeconds??null,ratioStale:globalRatio?.stale??true
 });
 const oiRatioLabel:Record<string,string>={
  oi_expanding_ratio_rising:'OI扩张 · 账户多空比上升',oi_expanding_ratio_falling:'OI扩张 · 账户多空比下降',
  oi_contracting_ratio_rising:'OI收缩 · 账户多空比上升',oi_contracting_ratio_falling:'OI收缩 · 账户多空比下降',
  oi_expanding_ratio_flat:'OI扩张 · 账户多空比变化较小',oi_contracting_ratio_flat:'OI收缩 · 账户多空比变化较小',
  mixed_or_flat:'变化未达到观察阈值',unavailable:'暂不可联动'
 };
 return <section className="perpetual-context-panel panel">
  <div className="perpetual-context-head"><span><Activity size={15}/><b>永续合约持仓与费率</b></span>
   <div><select aria-label="永续数据交易所" value={venue} onChange={e=>setVenue(e.target.value as Venue)} disabled={disabled||!supported}><option value="Binance">Binance</option><option value="OKX">OKX</option></select>
    <button type="button" onClick={()=>setRevision(v=>v+1)} disabled={disabled||!supported||status==='loading'} aria-label="刷新永续数据"><RefreshCw size={14}/></button></div>
  </div>
  {disabled||!supported?<p className="perpetual-context-note">仅在实时加密货币 USDT 交易对中读取公开永续数据；回放和导入数据不请求实时合约信息。</p>:<>
   <div className="perpetual-context-grid">
    <div><span>未平仓量 · USD · {venue} · OI周期 {oi?.period??'等待数据'}</span><strong>{last?formatMoney(last.oiUsd):'—'}</strong><small>{oiChange===null?(points.length<6?'有效连续样本不足 6 条，暂不计算变化率':`存在 ${oi?.missingSlots??0} 个缺失周期，暂不计算变化率`):(oiChange>=0?'+':'')+oiChange.toFixed(2)+'% · '+points.length+' 个样本'}</small></div>
    <div><span>最近已结算资金费率</span><strong>{formatRate(latestFunding?.realizedRate??null)}</strong><small>预测/发布值：{formatRate(latestFunding?.predictedRate??null)}</small></div>
   </div>
   <div className="perpetual-ratio-grid">{ratios.map((result)=>{const point=result.points.at(-1);const series=result.series??point?.series??'global-accounts';const crowding=evaluateLongShortCrowding(result.points,{venue,instrumentId:venue==='Binance'?symbol:symbol.replace(/USDT$/,'-USDT-SWAP'),series,expectedIntervalSeconds:result.expectedIntervalSeconds??300,latestAgeSeconds:result.latestAgeSeconds??null,stale:result.stale??true});const crowdingLabel=crowding.state==='crowded_long'?'历史高位·多头拥挤':crowding.state==='crowded_short'?'历史低位·空头拥挤':crowding.state==='neutral'?'历史常见区间':crowding.state==='insufficient'?'样本不足':'不可用';return <div key={series}><span>{ratioLabels[series]}</span><strong>{point?point.ratio.toFixed(3)+' : 1':'—'}</strong><small>{point?.longShare===null||point?.longShare===undefined?'占比不可用':`多头 ${ (point.longShare*100).toFixed(1)}% · 空头 ${((point.shortShare??0)*100).toFixed(1)}%`}</small><small>{point?.shareBasis==='derived_from_ratio'?'占比由比值换算':point?'交易所返回占比':'等待数据'}</small><small>拥挤诊断：{crowdingLabel}{crowding.percentile===null?'':` · ${crowding.percentile.toFixed(1)}分位`}</small><small>{crowding.trend==='rising'?'近6样本上升':crowding.trend==='falling'?'近6样本下降':crowding.trend==='flat'?'近6样本变化较小':'趋势样本不足'}</small><small>{crowding.reason}</small>{result.gapCount? <small>历史缺口 {result.gapCount} 处</small>:null}{result.latestAgeSeconds!==null&&result.latestAgeSeconds!==undefined?<small>{result.stale?'过期 · ':''}数据距今 {Math.floor(result.latestAgeSeconds/60)} 分钟</small>:null}</div>;})}{venue==='Binance'&&<div><span>大户账户/持仓比例</span><strong>未接入</strong><small>交易所接口需要 API Key；当前只使用免密公开数据。</small></div>}</div>
   <div className="perpetual-ratio-relation">
    <span>Binance USDⓈ-M：OI × 全市场账户多空比（周期末精确配对）</span>
    <strong>{oiRatioLabel[oiRatioRelation.state]}</strong>
    <small>{oiRatioRelation.oiChangePct===null?"OI变化：—":"OI变化："+(oiRatioRelation.oiChangePct>=0?"+":"")+oiRatioRelation.oiChangePct.toFixed(2)+"%"} · {oiRatioRelation.ratioChangePct===null?"多空比变化：—":"多空比变化："+(oiRatioRelation.ratioChangePct>=0?"+":"")+oiRatioRelation.ratioChangePct.toFixed(2)+"%"}</small>
    <small>{oiRatioRelation.samples?`同步样本：${oiRatioRelation.samples} 组 · ${oiRatioRelation.firstPeriodTime?new Date(oiRatioRelation.firstPeriodTime*1000).toLocaleString():""} 至 ${oiRatioRelation.lastPeriodTime?new Date(oiRatioRelation.lastPeriodTime*1000).toLocaleString():""}`:""}</small>\n    <small>{oiRatioRelation.reason}</small>
   </div>
   <div className="perpetual-context-footer"><span>{status==='loading'?'正在更新…':status==='ready'?'公开数据 · 只读':status==='unavailable'?'数据不可用':'等待请求'}</span><span>{last?new Date(last.periodTime*1000).toLocaleTimeString(undefined,{hour12:false}):''}</span></div>
   {error&&<p className="perpetual-context-note">{error}</p>}
   {oi?.warnings.map((warning,i)=><p className="perpetual-context-note" key={'oi-'+i}>{warning}</p>)}
   {funding?.warnings.map((warning,i)=><p className="perpetual-context-note" key={'funding-'+i}>{warning}</p>)}
   {venue==='OKX'&&<p className="perpetual-context-note">OKX 历史 OI 时间戳语义尚未确认，不参与价格/OI 对齐评分。</p>}
   {oi?.limited&&<p className="perpetual-context-note">已达到接口返回数量上限，历史窗口可能不完整。</p>}
   {oi&&oi.gapCount!==undefined&&oi.gapCount>0&&<p className="perpetual-context-note">OI 历史存在 {oi.gapCount} 处时间缺口，估算缺失 {oi.missingSlots??0} 个周期；不插值、不拼接变化率。</p>}
   <p className="perpetual-context-note">账户多空比统计净多/净空账户比例，不等于资金量；大户账户比与大户持仓比是不同统计口径。拥挤诊断至少需要100条同口径、连续样本，按该合约自身历史分位计算，不使用跨币种固定阈值；它们均为情绪背景，不单独构成交易信号。OKX 多空比时间戳语义尚未确认，不与K线精确对齐；卡片显示的是原始时间戳距今时长，不能视为已验证的周期结束时间。</p>
  </>}
 </section>;
}
