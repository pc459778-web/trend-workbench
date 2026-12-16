'use client';

import type { ComprehensiveAssessment } from '@/lib/comprehensive-assessment';

type Props = { assessment: ComprehensiveAssessment; language: 'zh' | 'en' };
const labels = {
  zh: { title:'AI 综合证据评估', long:'偏多', short:'偏空', wait:'观望', insufficient:'数据不足', risk:'风险', evidence:'支持证据', invalidation:'判断失效条件', none:'暂无明确失效条件', crossed:'实时价格已越过参考价，等待已完成K线确认', notCrossed:'实时价格尚未越过参考价', unavailable:'暂无可验证的实时价格', score:'证据分', note:'评分表示当前证据强弱，不是胜率或收益预测。', reasons:'风险提示' },
  en: { title:'Comprehensive evidence assessment', long:'Bullish', short:'Bearish', wait:'Wait', insufficient:'Insufficient data', risk:'Risk', evidence:'Supporting evidence', invalidation:'Invalidation conditions', none:'No explicit invalidation available', crossed:'Live price crossed the reference level; waiting for a completed candle confirmation', notCrossed:'Live price has not crossed the reference level', unavailable:'No verifiable live price available', score:'Evidence score', note:'Scores describe evidence strength, not win probability or expected return.', reasons:'Risk notes' },
};
const riskLabel = (risk: ComprehensiveAssessment['risk'], en:boolean) => ({LOW:en?'Low':'低',MEDIUM:en?'Medium':'中',HIGH:en?'High':'高',UNKNOWN:en?'Unknown':'未知'}[risk]);
export default function ComprehensiveAssessmentPanel({assessment,language}:Props) {
  const en=language==='en', l=labels[language], decision=assessment.decision;
  const decisionLabel=decision==='LONG'?l.long:decision==='SHORT'?l.short:decision==='WAIT'?l.wait:l.insufficient;
  return <section className="comprehensive-assessment panel">
    <div className="card-top"><span>{l.title}</span><span className={`mini-tag assessment-${assessment.risk.toLowerCase()}`}>{l.risk} · {riskLabel(assessment.risk,en)}</span></div>
    <div className={`assessment-decision assessment-${decision.toLowerCase()}`}>{decisionLabel}</div>
    {assessment.bullScore!==null&&assessment.bearScore!==null ? <div className="assessment-scores">
      <div><span>{en?'Bull evidence':'多方证据'}</span><strong className="positive">{assessment.bullScore.toFixed(1)}</strong></div>
      <div><span>{en?'Bear evidence':'空方证据'}</span><strong className="negative">{assessment.bearScore.toFixed(1)}</strong></div>
    </div>:<p className="micro-copy">{assessment.note}</p>}
    {assessment.riskReasons.length>0&&<div className="assessment-group"><b>{l.reasons}</b><ul>{assessment.riskReasons.map((x,i)=><li key={i}>{x}</li>)}</ul></div>}
    {assessment.evidence.length>0&&<div className="assessment-group"><b>{l.evidence}</b><ul>{assessment.evidence.map((x,i)=><li key={i}><span className={x.direction==='long'?'positive':x.direction==='short'?'negative':''}>{x.source}</span> · {x.detail}</li>)}</ul></div>}
    <div className="assessment-group"><b>{l.invalidation}</b>{assessment.invalidations.length?<ul>{assessment.invalidations.map((x,i)=><li key={i}>{x.side==='long'?(en?'Long':'多方'):(en?'Short':'空方')} · {x.condition}{x.price!==null? ` (${x.price}) · ${x.quoteStatus==='crossed'?l.crossed:x.quoteStatus==='not-crossed'?l.notCrossed:l.unavailable}`:''}</li>)}</ul>:<p>{l.none}</p>}</div>
    <p className="assessment-foot">{l.note} {assessment.asOf?new Date(assessment.asOf*1000).toLocaleString(en?'en-US':'zh-CN'):''}</p>
  </section>;
}
