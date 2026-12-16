import type { Analysis } from './market-types.ts';
import type { MarketForecast } from './forecast-types.ts';

export interface EntryEvidenceComponent {
  key:'structure'|'higher'|'momentum'|'volume'|'regime'|'risk';
  label:string;
  weight:number;
  score:number;
  detail:string;
}
export interface EntryEvidenceResult {
  status:'ready'|'insufficient';
  direction:'long'|'short'|'neutral';
  score:number|null;
  coveragePct:number;
  components:EntryEvidenceComponent[];
  warnings:string[];
  reason:string;
  asOf:number|null;
}
const blank=(reason:string,direction:'long'|'short'|'neutral'='neutral'):EntryEvidenceResult=>({
  status:'insufficient',direction,score:null,coveragePct:0,components:[],warnings:[],reason,asOf:null,
});
const clamp=(n:number,min=0,max=100)=>Math.max(min,Math.min(max,n));
const round=(n:number)=>Math.round(n);
const weights={structure:35,higher:25,momentum:10,volume:10,regime:10,risk:10} as const;

/** A transparent evidence-strength index, never a probability or entry instruction.
 * Requires same-snapshot current/higher timeframe, momentum, volume, regime and risk data.
 * It reads only the supplied analysis/forecast snapshot and never changes signal rules. */
export function calculateEntryEvidence(analysis:Analysis|null,forecast:MarketForecast|null,dataFresh=true):EntryEvidenceResult {
  if(!analysis||!forecast)return blank('行情或分析数据尚未就绪。');
  if(!dataFresh)return blank('行情数据已过期，暂不评分。');
  if(forecast.status!=='ready')return blank('当前周期结构或历史数据不足，暂不评分。');
  const direction=forecast.direction;
  if(direction==='neutral')return blank('当前没有明确的多空方向，暂不评分。');
  if(analysis.macd.length<35||!analysis.input||analysis.input.count<35)
    return blank('有效样本不足35根已完成K线，暂不评分。',direction);
  const c=analysis.confluence,tf=forecast.timeframeAssessment,regime=forecast.regime;
  if(!c||!tf||tf.reason!=='ready'||tf.status==='unavailable'||tf.higherAsOf===null||tf.asOf===null
    ||tf.higherAsOf>tf.asOf||c.asOf!==tf.asOf||tf.asOf!==forecast.structureAsOf)
    return blank('高周期数据缺失、时间不匹配或尚未确认，暂不评分。',direction);
  if(c.macd.status!=='ready'||c.volume.status!=='ready'||regime?.status!=='ready')
    return blank('动量、成交量或行情状态数据不完整，暂不评分。',direction);
  const side=forecast[direction];
  if(side.status!=='ready'||!Number.isFinite(forecast.referencePrice)||!forecast.referencePrice
    ||!Number.isFinite(side.invalidationPrice)||!side.targets?.[0]?.price)
    return blank('缺少有效的结构失效位或目标价，暂不评分。',direction);

  const sign=direction==='long'?1:-1;
  const structural=analysis.bias.factors.slice(0,3);
  if(structural.length!==3||structural.some(f=>!Number.isFinite(f.value)))
    return blank('缠论结构证据不完整，暂不评分。',direction);
  const structuralSum=structural.reduce((sum,f)=>sum+f.value,0);
  const structureScore=round(clamp(50+sign*structuralSum/37*50));
  const higherScore=tf.status==='aligned'?100:tf.status==='countertrend'?0:50;
  const higherDetail=tf.status==='aligned'?'高低周期同向':tf.status==='countertrend'?'高低周期方向冲突':'高周期方向混合';

  const macdDirection=c.macd.direction;
  const momentumScore=macdDirection===direction
    ?c.macd.momentum==='strengthening'?100:c.macd.momentum==='weakening'?60:80
    :macdDirection==='neutral'?50:0;
  const volumeDirection=c.volume.priceDirection;
  const participation=c.volume.participation;
  const volumeBase=participation==='expanded'?100:participation==='normal'?70:participation==='low'?30:50;
  const volumeScore=volumeDirection===direction?volumeBase:volumeDirection==='neutral'?round(volumeBase*.55):0;

  const regimeScore=regime.state==='volatile'?0
    :regime.state==='trend'?regime.direction===direction?100:regime.direction==='neutral'?50:0
    :regime.state==='transition'?60:40;

  const reference=forecast.referencePrice;
  const risk=Math.abs(reference-side.invalidationPrice);
  const reward=Math.abs(side.targets[0].price-reference);
  if(!(risk>0&&reward>0&&Number.isFinite(risk)&&Number.isFinite(reward)))
    return blank('无法可靠计算结构风险回报，暂不评分。',direction);
  const directionalGeometry=direction==='long'
    ?side.invalidationPrice<reference&&side.targets[0].price>reference
    :side.invalidationPrice>reference&&side.targets[0].price<reference;
  if(!directionalGeometry)return blank('当前价格已偏离有效结构风险回报区间，暂不评分。',direction);
  const rr=reward/risk;
  const riskScore=rr>=2?100:rr>=1.5?85:rr>=1.2?65:rr>=1?45:15;
  const components:EntryEvidenceComponent[]=[
    {key:'structure',label:'缠论结构',weight:weights.structure,score:structureScore,detail:structural.map(f=>f.detail).join('；')},
    {key:'higher',label:'多周期一致性',weight:weights.higher,score:higherScore,detail:higherDetail},
    {key:'momentum',label:'MACD动量',weight:weights.momentum,score:momentumScore,detail:c.macd.momentum==='strengthening'?'动量增强':c.macd.momentum==='weakening'?'动量减弱':'动量平稳'},
    {key:'volume',label:'成交量参与',weight:weights.volume,score:volumeScore,detail:`量能${participation==='expanded'?'放大':participation==='normal'?'正常':participation==='low'?'偏低':'未知'}；${volumeDirection===direction?'价格方向支持':volumeDirection==='neutral'?'方向不明确':'价格方向相反'}`},
    {key:'regime',label:'行情状态',weight:weights.regime,score:regimeScore,detail:regime.state==='trend'?'趋势行情':regime.state==='range'?'区间行情':regime.state==='volatile'?'异常高波动':'趋势转换'},
    {key:'risk',label:'结构风险回报',weight:weights.risk,score:riskScore,detail:`首目标结构风险回报约 1:${rr.toFixed(2)}`},
  ];
  const score=round(components.reduce((sum,item)=>sum+item.score*item.weight/100,0));
  const warnings:string[]=[];
  if(tf.status==='countertrend')warnings.push('高低周期方向冲突，评分已扣分；不应忽略高周期反向风险。');
  if(macdDirection!==direction)warnings.push('MACD动量没有支持当前方向。');
  if(volumeDirection!==direction)warnings.push('成交量对应的价格方向未支持当前方向。');
  if(regime.state==='volatile')warnings.push('当前处于高波动状态，结构风险显著增加。');
  if(rr<1.5)warnings.push('首目标风险回报低于1.5，进场条件不理想。');
  return {status:'ready',direction,score,coveragePct:100,components,warnings,reason:'六项证据均通过完整性检查。',asOf:forecast.asOf};
}
