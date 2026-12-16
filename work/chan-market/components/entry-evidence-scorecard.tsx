"use client";
import type { Analysis } from '@/lib/market-types';
import type { MarketForecast } from '@/lib/forecast-types';
import { calculateEntryEvidence } from '@/lib/entry-evidence-score';
import { useLanguage } from '@/lib/language';

export default function EntryEvidenceScorecard({analysis,forecast,dataFresh=true}:{analysis:Analysis|null;forecast:MarketForecast|null;dataFresh?:boolean}) {
  const {t}=useLanguage();
  const result=calculateEntryEvidence(analysis,forecast,dataFresh);
  const ready=result.status==='ready'&&result.score!==null;
  const tone=result.direction==='long'?'#16845b':result.direction==='short'?'#bd4653':'#71808a';
  return <section className="entry-evidence-card" aria-label={t('进场综合评分','Entry evidence score')}>
    <header className="entry-evidence-head">
      <div><strong>{t('进场综合评分','Entry evidence score')}</strong><small>{t('证据强弱，不代表胜率','Evidence strength, not win probability')}</small></div>
      <span className="entry-evidence-direction" style={{color:tone}}>{result.direction==='long'?t('偏多','Long'):result.direction==='short'?t('偏空','Short'):t('观望','Wait')}</span>
    </header>
    {ready?<>
      <div className="entry-evidence-total"><strong style={{color:tone}}>{result.score}</strong><span>/100</span><small>{t('数据覆盖','Coverage')} {result.coveragePct}%</small></div>
      <div className="entry-evidence-track" role="img" aria-label={t(`证据评分 ${result.score} 分，共100分`, `Evidence score ${result.score} out of 100`)}><i style={{width:`${result.score}%`,background:tone}}/></div>
      <div className="entry-evidence-factors">{result.components.map(item=><div className="entry-evidence-factor" key={item.key}>
        <div><span>{t(item.label,item.key==='structure'?'Chan structure':item.key==='higher'?'Multi-timeframe alignment':item.key==='momentum'?'MACD momentum':item.key==='volume'?'Volume participation':item.key==='regime'?'Market regime':'Structural risk/reward')}</span><b>{item.score}/100</b></div>
        <div className="entry-evidence-factor-track"><i style={{width:`${item.score}%`}}/></div>
        <small>{item.detail}</small>
      </div>)}</div>
      {result.warnings.length>0&&<ul className="entry-evidence-warnings">{result.warnings.map(w=><li key={w}>{w}</li>)}</ul>}
      <small className="entry-evidence-foot">{t('评分按当前同一行情截面计算；不构成自动下单指令。','Calculated from one aligned market snapshot; not an order instruction.')}</small>
    </>:<div className="entry-evidence-unavailable"><strong>{t('暂无法评分','Score unavailable')}</strong><p>{result.reason}</p><small>{t('数据不足时不生成分数，也不以中性占位分代替。','No score is produced when evidence is insufficient; a neutral placeholder is never substituted.')}</small></div>}
  </section>;
}
