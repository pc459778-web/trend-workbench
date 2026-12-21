"use client";

import {useEffect,useState} from 'react';
import {BrainCircuit,RefreshCw,ShieldAlert,ChevronDown,ChevronUp} from 'lucide-react';
import type {Market,Interval} from '@/lib/market-types';

type Opinion={agentId:string;providerModelId?:string;role:string;direction:'LONG'|'SHORT'|'NEUTRAL';confidence:number;reasons:string[];risks:string[];invalidation:string[]};
type AiStatus={configuredModels:number;roles:string[];ready:boolean;warnings:string[]};
type Result={status:'AGREED'|'CONFLICT'|'INSUFFICIENT'|'ERROR'|'RISK_BLOCKED';direction:'LONG'|'SHORT'|'NEUTRAL';confidence:number;agreement:number;summary:string;opinions:Opinion[];errors:{agentId:string;message:string}[];evidence?:{source:string;technicalEvidence:string[];perpetualStatus:string};configWarnings?:string[];disclaimer?:string;engineMode?:string;debate?:{challenges:{modelId:string;targetModelId:string;agrees:boolean;objection:string;counterEvidenceIds:string[]}[];proposal:{side:string;decision:string;rationale:string;unresolvedConflicts:string[]}|null;result:{approved:boolean;blockedBy:string[]};gates:Record<string,boolean>;estimatedCostUsd:number};riskGate?:{status:'PASS'|'BLOCKED'|'NOT_APPLICABLE';riskReward:number|null;stopDistanceAtr:number|null;reasons:string[];disclaimer:string}};
const roleNames:Record<string,string>={trend:'趋势分析',momentum:'动能分析',levels:'支撑阻力',risk:'风险分析',challenger:'反方质疑'};
const gateNames:Record<string,string>={dataFresh:'行情新鲜',dataComplete:'数据完整',closedCandleTrigger:'收盘K线触发',priceInsideEntryZone:'价格位于入场区',higherTimeframesAligned:'高周期一致',energyConfirmed:'能量确认',riskRewardAtLeastMinimum:'风险回报达标',noInvalidation:'策略未失效',marketRegimeConfirmed:'趋势环境与方向一致'};
export default function AiConsensusPanel({market,symbol,interval,enabled,onDebateSnapshot}:{market:Market;symbol:string;interval:Interval;enabled:boolean;onDebateSnapshot?:(snapshot:{snapshotId:string;symbol:string;interval:string})=>void}){
  const [result,setResult]=useState<Result|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[expanded,setExpanded]=useState(true),[status,setStatus]=useState<AiStatus|null>(null),[statusError,setStatusError]=useState('');
  const supported=market==='crypto'&&symbol.endsWith('USDT')&&['5m','15m','1h','4h'].includes(interval);
  useEffect(()=>{if(!enabled||!supported){setStatus(null);return;}const controller=new AbortController();fetch('/api/ai-status',{signal:controller.signal}).then(async response=>{const data=await response.json();if(!response.ok)throw new Error(data.error||'模型配置状态暂不可用');setStatus(data as AiStatus);setStatusError('');}).catch(error=>{if(!controller.signal.aborted)setStatusError(error instanceof Error?error.message:'模型状态读取失败');});return()=>controller.abort();},[enabled,supported,symbol,interval]);
  async function run(){
    if(!supported||!enabled||busy)return;
    setBusy(true);setError('');setResult(null);
    try{
      const response=await fetch('/api/ai-consensus',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({symbol,interval})});
      const payload=await response.json();
      if(!response.ok)throw new Error(payload.error||'大模型研判暂不可用。');
      setResult(payload as Result);\n      if(typeof payload?.debate?.snapshotId==='string')onDebateSnapshot?.({snapshotId:payload.debate.snapshotId,symbol,interval});
    }catch(e){setError(e instanceof Error?e.message:'研判请求失败，请稍后重试。');}
    finally{setBusy(false);}
  }
  return <section className="ai-consensus-card panel">
    <div className="card-top"><span><BrainCircuit size={15}/>多模型协同研判</span><button type="button" className="ai-collapse" onClick={()=>setExpanded(v=>!v)} aria-expanded={expanded}>{expanded?<ChevronUp size={15}/>:<ChevronDown size={15}/>}</button></div>
    {expanded&&<>
      <p className="micro-copy">趋势、动能、支撑阻力、风险与反方模型独立分析；意见不一致时保持观望。</p>
      {supported&&enabled&&status&&<p className={status.ready?'ai-muted':'ai-error'}>{status.ready?`已配置 ${status.configuredModels} 个模型 · ${status.roles.map(role=>roleNames[role]??role).join('、')}`:`已配置 ${status.configuredModels} 个模型；完整辩论至少需要3个带调用成本估值的模型。`}</p>}
      {statusError&&<p className="ai-muted">{statusError}</p>}
      {status?.warnings.map((warning,i)=><p className="ai-muted" key={i}>{warning}</p>)}
      <button type="button" className="ai-run-button" disabled={!supported||!enabled||busy||status?.ready!==true} onClick={()=>void run()}>{busy?<RefreshCw size={14} className="spin"/>:<BrainCircuit size={14}/>} {busy?'多模型分析中…':'启动多模型研判'}</button>
      {!supported&&<p className="ai-muted">目前仅支持 USDT 加密交易对的 5m、15m、1h、4h 周期。</p>}
      {supported&&!enabled&&<p className="ai-muted">请切回最新实时行情后研判；历史回放、导入数据和缓存行情不参与。</p>}
      {error&&<p className="ai-error" role="alert"><ShieldAlert size={13}/>{error}</p>}
      {result&&<>
        <div className="ai-result-head"><span className={result.status==='AGREED'?'ai-agreed':'ai-neutral'}>{result.status==='AGREED'?(result.direction==='LONG'?'多模型偏多':result.direction==='SHORT'?'多模型偏空':'中性'):'暂不形成方向'}</span><span>一致度 {result.agreement}% · 置信度 {result.confidence}</span></div>
        <p className="ai-summary">{result.summary}</p>
        {result.riskGate&&<div className="ai-evidence"><b>独立风控：{result.riskGate.status==='PASS'?'通过基础过滤':result.riskGate.status==='BLOCKED'?'否决方向':'不适用'}</b>{result.riskGate.reasons.map((reason,i)=><p key={i}>{reason}</p>)}<small>{result.riskGate.disclaimer}</small></div>}
        <div className="ai-opinions">{result.opinions.map(o=><article key={o.agentId}><div><b>{roleNames[o.role]||o.role}</b><span className={o.direction==='LONG'?'positive':o.direction==='SHORT'?'negative':''}>{o.direction==='LONG'?'看多':o.direction==='SHORT'?'看空':'观望'} · {o.confidence}</span></div><small>模型：{o.providerModelId||o.agentId}</small>{o.reasons.slice(0,2).map((r,i)=><p key={i}>{r}</p>)}{o.risks.length>0&&<small>风险：{o.risks.slice(0,2).join('；')}</small>}</article>)}</div>
        {result.debate&&<details className="ai-evidence"><summary>多模型交叉质疑与中央裁决（{result.debate.challenges.length} 条有效质疑）</summary>
          {result.debate.challenges.map((challenge,i)=><article key={i}><b>{challenge.modelId} → 质疑 {challenge.targetModelId}</b><p>{challenge.agrees?'认可对方结论':'提出反对意见'}：{challenge.objection}</p><small>反证ID：{challenge.counterEvidenceIds.join('、')}</small></article>)}
          {result.debate.proposal&&<article><b>中央裁决：{result.debate.proposal.side} · {result.debate.proposal.decision}</b><p>{result.debate.proposal.rationale}</p>{result.debate.proposal.unresolvedConflicts.map((item,i)=><small key={i}>未解决冲突：{item}</small>)}</article>}
          <p><b>本地硬门槛</b> · {Object.entries(result.debate.gates).map(([key,passed])=><span key={key}>{gateNames[key]??key}：{passed?'通过':'未通过'}；</span>)}</p>
          {result.debate.result.blockedBy.map((reason,i)=><p key={i}>阻断：{reason}</p>)}
          <small>预估调用成本：{result.debate.estimatedCostUsd.toFixed(4)} USD（按配置估值，不代表最终账单）</small>
        </details>}
        {result.evidence&&<details className="ai-evidence"><summary>行情证据与数据来源</summary><p>行情源：{result.evidence.source} · 合约能量：{result.evidence.perpetualStatus}</p>{result.evidence.technicalEvidence.map((x,i)=><p key={i}>{x}</p>)}</details>}
        {result.errors.length>0&&<p className="ai-muted">部分模型失败：{result.errors.map(x=>x.agentId).join('、')}</p>}
        {result.configWarnings?.map((x,i)=><p className="ai-muted" key={i}>{x}</p>)}
        <p className="ai-disclaimer">{result.disclaimer}</p>
      </>}
    </>}
  </section>;
}
