import type { MarketForecast, ReadyForecastSide } from '@/lib/forecast-types';
import type { ForecastRecord } from '@/lib/forecast-journal';
import { evaluateEntryReadiness } from '@/lib/entry-readiness';
import { useLanguage, type Language } from '@/lib/language';
import { priceText } from './terminal-chart';
import { forecastCondition, forecastKind, forecastSummary, forecastTargetLabel } from './forecast-copy';
import ForecastTitleText from './forecast-title-text';

function ForecastLevels({side,language,alternative=false}:{side:ReadyForecastSide;language:Language;alternative?:boolean}) {
  const t=(zh:string,en:string)=>language==='zh'?zh:en;
  return <article className={`forecast-side ${side.side}${alternative?' alternative':''}`} data-testid={`forecast-side-${side.side}`}>
    <header><h3>{side.side==='long'?t('做多方案','Long setup'):t('做空方案','Short setup')}{alternative&&t(' · 备选',' · Alternative')}</h3><span>{forecastKind(side,language)}</span></header>
    <div className="forecast-zone"><span>{t('入场区间','Entry zone')}</span><strong>{priceText(side.zoneLow)} – {priceText(side.zoneHigh)}</strong></div>
    <div className="forecast-level-grid">
      <div className="forecast-invalidation"><span>{t('止损价','Stop loss')}</span><strong>{priceText(side.invalidationPrice)}</strong></div>
      {side.targets.map((target,i)=><div key={i}><span>{forecastTargetLabel(i,target.estimated,language)}</span><strong>{priceText(target.price)}</strong></div>)}
    </div>
    <p className="forecast-condition">{forecastCondition(side,language,priceText)}</p>
  </article>;
}

export default function ForecastPanel({forecast,dataFresh=true,entryRecord,currentPrice,language:override}:{forecast:MarketForecast;dataFresh?:boolean;entryRecord?:ForecastRecord;currentPrice?:number|null;language?:Language}) {
  const languageContext=useLanguage(),language=override??languageContext.language;
  const t=(zh:string,en:string)=>language==='zh'?zh:en,locale=language==='zh'?'zh-CN':'en-US';
  const time=(value:number|null)=>value===null?'—':new Date(value*1000).toLocaleString(locale,{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
  const primary=forecast.direction==='neutral'?null:forecast[forecast.direction];
  const other=forecast.direction==='long'?forecast.short:forecast.long;
  const ready=dataFresh&&forecast.status==='ready';
  const readiness=evaluateEntryReadiness(entryRecord,currentPrice??null,dataFresh);
  const readinessCopy:Record<typeof readiness,[string,string,string,string]> = {
    paused:['行情数据未及时更新','Signals paused because market data is stale.','请先恢复新鲜行情，当前不判断是否进场。','Refresh the feed before assessing an entry.'],
    unconfirmed:['尚未确认，暂不进场','Not confirmed — do not enter.','方向倾向不等于进场信号；等待有效监测记录。','Directional bias is not an entry signal; waiting for a valid monitor record.'],
    waiting:['等待价格进入入场区','Waiting for price to reach the entry zone.','价格尚未进入预设区间，不提前进场。','Price has not reached the planned zone.'],
    'in-zone':['已进入观察区，等待K线收盘确认','In the watch zone — awaiting candle close.','价格进入区间不等于触发；必须等本周期K线收盘确认。','Entering the zone is not a trigger; the current timeframe candle must close and confirm.'],
    ready:['触发已确认，可评估进场','Trigger confirmed — entry may be evaluated.','价格触发且已完成K线确认，当前价格仍在原入场区；仍需自行核对风险，不代表保证成交。','The touch and completed-bar close are confirmed, and price remains in the original zone. Recheck risk; execution is not guaranteed.'],
    'left-zone':['已离开入场区，不追价','Price left the entry zone — do not chase.','虽然曾确认触发，但当前价格已偏离原区间，不再视为新的进场机会。','The trigger was confirmed, but price has moved outside the original zone. This is not a fresh entry.'],
    missed:['已错过本次入场区，不追价','Entry zone missed — do not chase.','价格已经越过原入场区，等待下一次新结构，不追单。','Price has moved beyond the original zone. Wait for a new setup.'],
    invalidated:['信号已失效','Signal invalidated.','已完成K线触发结构失效条件，停止使用这组点位。','A completed candle invalidated the setup. Stop using these levels.'],
    expired:['方案已过期','Setup expired.','规定观察周期内没有确认触发，不再沿用旧方案。','The setup was not confirmed within its observation window.'],
    ambiguous:['触发顺序不明确，暂不进场','Trigger order is ambiguous — do not enter.','同一根K线内风险位与触发/目标先后无法确认。','The order of stop, trigger and target events cannot be established.'],
    'data-gap':['行情断档，暂停判断','Data gap — assessment paused.','监测数据不连续，恢复连续行情后再评估。','Monitoring data is discontinuous; wait for a continuous feed.'],
    'target-reached':['目标价已触及，不是新的进场机会','Target reached — not a fresh entry.','原方案目标位已经触及，不要把旧信号当作现在仍可进场。','A target from the original setup has been reached; do not treat it as a current entry.'],
  };
  const [titleZh,titleEn,detailZh,detailEn]=readinessCopy[readiness];
  return <section className="forecast-panel" aria-label={t('后续走势预判','Forward market outlook')} data-testid="forecast-panel">
    <div className={`forecast-heading ${ready?forecast.direction:'neutral'}`}><h2><ForecastTitleText forecast={forecast} language={language} dataFresh={dataFresh}/></h2><p>{forecastSummary(forecast,language,dataFresh)}</p></div>
    <div className={`entry-readiness ${readiness}`} role="status" data-testid="entry-readiness">
      <strong>{t(titleZh,titleEn)}</strong>
      <p>{t(detailZh,detailEn)}</p>
      {currentPrice!==null&&currentPrice!==undefined&&Number.isFinite(currentPrice)&&<small>{t('当前价格','Current price')} {priceText(currentPrice)}</small>}
    </div>
    <div className="forecast-reference"><span>{t('基准价格','Reference price')} <b>{forecast.referencePrice===null?'—':priceText(forecast.referencePrice)}</b></span><span>{t('基准K线','Reference candle')} {time(forecast.referenceTime)}</span><span>{t('结构时间','Structure time')} {time(forecast.structureAsOf)}</span></div>
    {ready&&primary?.status==='ready'?<>
      <ForecastLevels side={primary} language={language}/>
      {other.status==='ready'&&<details className="forecast-alternative"><summary>{other.side==='long'?t('查看做多方案（备选）','View long setup (alternative)'):t('查看做空方案（备选）','View short setup (alternative)')}</summary><ForecastLevels side={other} language={language} alternative/></details>}
    </>:ready&&<div className="forecast-boundaries" data-testid="forecast-neutral-levels">
      <div><span>{forecast.support?.estimated?t('参考支撑（估算）','Reference support (estimated)'):t('参考支撑','Reference support')}</span><strong>{forecast.support?priceText(forecast.support.price):'—'}</strong></div>
      <div><span>{forecast.resistance?.estimated?t('参考阻力（估算）','Reference resistance (estimated)'):t('参考阻力','Reference resistance')}</span><strong>{forecast.resistance?priceText(forecast.resistance.price):'—'}</strong></div>
    </div>}
    {ready&&<p className="forecast-foot">{t('以上为参考价位；止盈不保证到达，工具不会自动下单。','These are reference levels. Take-profit prices are not guaranteed to be reached; the tool does not place orders.')}{forecast.context.market==='cn'&&t(' A股做空方案用于看空或减仓参考。',' For A-shares, short setups indicate downside or position-reduction context.')}</p>}
  </section>;
}
