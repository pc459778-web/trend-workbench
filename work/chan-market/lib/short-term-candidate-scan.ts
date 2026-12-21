import type { Candle, Interval } from './market-types.ts';
import type { ShortTermEnergyResult } from './short-term-energy.ts';
import { evaluateMarketRegime, type MarketRegime } from './market-regime.ts';
import { detectSupportResistance } from './support-resistance.ts';
import { calculateTechnicalIndicators } from './technical-indicators.ts';

export type SignalFamily = 'momentum-burst' | 'trend-pullback' | 'breakout-retest';
export interface HigherTimeframeInput { interval: Interval; candles: Candle[] }
export interface CandidateInput {
  symbol: string;
  interval: '5m' | '15m';
  candles: Candle[];
  higher: HigherTimeframeInput[];
  energy?: ShortTermEnergyResult;
  fundingRate?: number | null;
  derivativeVenue?: string;
  minRiskReward?: number;
}
export interface SignalCandidate {
  id: string;
  symbol: string;
  interval: Interval;
  family: SignalFamily;
  side: 'long' | 'short';
  score: number;
  coveragePct: number;
  triggerPrice: number;
  invalidationPrice: number;
  targetPrice: number;
  riskReward: number;
  nearestSupport?: { low:number; high:number; touches:number; distancePct:number; timeframe:Interval } | null;
  nearestResistance?: { low:number; high:number; touches:number; distancePct:number; timeframe:Interval } | null;
  roomToOpposingZoneR?: number | null;
  takerImbalance?: number | null;
  oiChangePct?: number | null;
  fundingRate?: number | null;
  derivativeVenue?: string;
  asOf: number;
  reasons: string[];
  warnings: string[];
  status: 'watch' | 'filtered';
  entryStatus: 'observe' | 'waiting' | 'ready';
  marketRegime: MarketRegime;
}

const valid = (bar: Candle) => Number.isFinite(bar.time) && Number.isFinite(bar.open)
  && Number.isFinite(bar.high) && Number.isFinite(bar.low) && Number.isFinite(bar.close)
  && Number.isFinite(bar.volume) && bar.open > 0 && bar.close > 0
  && bar.high >= Math.max(bar.open, bar.close, bar.low)
  && bar.low <= Math.min(bar.open, bar.close) && bar.volume >= 0;
const mean = (values: number[]) => values.length ? values.reduce((a,b)=>a+b,0)/values.length : 0;

/** Only an adequately sampled directional trend is eligible for a trade candidate. */
export function marketRegimeAllowsSide(regime: MarketRegime, side: 'long' | 'short'): boolean {
  return regime.status === 'ready' && regime.state === 'trend' && regime.direction === side;
}
const ema = (values: number[], period: number) => {
  if (values.length < period) return null;
  const alpha = 2 / (period + 1);
  let value = mean(values.slice(0, period));
  for (const next of values.slice(period)) value = next * alpha + value * (1-alpha);
  return value;
};
function closedBars(input: Candle[]) {
  const seen = new Map<number,Candle>();
  for (const bar of input) if (bar.closed === true && valid(bar)) seen.set(bar.time,bar);
  return [...seen.values()].sort((a,b)=>a.time-b.time);
}
function direction(input: Candle[]): 'up'|'down'|'flat'|'unknown' {
  const bars=closedBars(input);
  if(bars.length<20)return 'unknown';
  const closes=bars.map(b=>b.close),fast=ema(closes,8),slow=ema(closes,20);
  if(fast===null||slow===null)return 'unknown';
  const last=closes.at(-1)!;
  if(fast>slow&&last>fast)return 'up';
  if(fast<slow&&last<fast)return 'down';
  return 'flat';
}
function atr(bars:Candle[]) {
  const recent=bars.slice(-14);
  if(recent.length<14)return null;
  return mean(recent.map((bar,i)=>{
    const previous=bars[bars.length-recent.length+i-1];
    return Math.max(bar.high-bar.low,previous?Math.abs(bar.high-previous.close):0,previous?Math.abs(bar.low-previous.close):0);
  }));
}

/** Candidate discovery only: no orders, no future bars, no estimated live feed. */
export function scanShortTermCandidates(input: CandidateInput): SignalCandidate[] {
  if(input.candles.some(bar=>bar.closed===true&&!valid(bar)))return [];
  const closedTimes=input.candles.filter(bar=>bar.closed===true).map(bar=>bar.time);
  if(new Set(closedTimes).size!==closedTimes.length)return [];
  const bars=closedBars(input.candles);
  if(bars.length<30)return [];
  // Do not calculate EMA, volume baselines or trigger structures across missing candles.
  // A gap distorts the meaning of the last-N-bar windows even when every bar is individually valid.
  const recentWindow=bars.slice(-30);
  const gaps=recentWindow.slice(1).map((bar,index)=>bar.time-recentWindow[index].time);
  const expectedStep=[...gaps].sort((a,b)=>a-b)[Math.floor(gaps.length/2)];
  if(!Number.isFinite(expectedStep)||expectedStep<=0||gaps.some(step=>step!==expectedStep))return [];
  const marketRegime=evaluateMarketRegime(bars);
  const last=bars.at(-1)!, prior=bars.at(-2)!;
  const recent=bars.slice(-5), baseline=bars.slice(-25,-5);
  const relVol=mean(recent.map(b=>b.volume))/(mean(baseline.map(b=>b.volume))||Infinity);
  const atrValue=atr(bars);
  if(!atrValue||!Number.isFinite(relVol))return [];
  const higherDirections=input.higher.map(feed=>({interval:feed.interval,direction:direction(feed.candles)}));
  const known=higherDirections.filter(x=>x.direction!=='unknown'&&x.direction!=='flat');
  const longAligned=known.length>0&&known.every(x=>x.direction==='up');
  const shortAligned=known.length>0&&known.every(x=>x.direction==='down');
  const energy=input.energy?.status==='ready'?input.energy:undefined;
  const localLevels=detectSupportResistance(bars);
  const higherLevels=input.higher.map(feed=>({interval:feed.interval,levels:detectSupportResistance(feed.candles)}));
  const supportLevels=[
    ...(localLevels?.support?[{zone:localLevels.support,interval:input.interval}]:[]),
    ...higherLevels.flatMap(item=>item.levels?.support?[{zone:item.levels.support,interval:item.interval}]:[]),
  ].filter(item=>item.zone.high<last.close).sort((a,b)=>(last.close-a.zone.high)-(last.close-b.zone.high));
  const resistanceLevels=[
    ...(localLevels?.resistance?[{zone:localLevels.resistance,interval:input.interval}]:[]),
    ...higherLevels.flatMap(item=>item.levels?.resistance?[{zone:item.levels.resistance,interval:item.interval}]:[]),
  ].filter(item=>item.zone.low>last.close).sort((a,b)=>(a.zone.low-last.close)-(b.zone.low-last.close));
  const levels={support:supportLevels[0]?.zone??null,resistance:resistanceLevels[0]?.zone??null};
  const supportTimeframe=supportLevels[0]?.interval??null;
  const resistanceTimeframe=resistanceLevels[0]?.interval??null;
  const technical=calculateTechnicalIndicators(bars);
  const flowLong=energy?.takerImbalance!=null&&energy.takerImbalance>0.05;
  const flowShort=energy?.takerImbalance!=null&&energy.takerImbalance< -0.05;
  const flowKnown=energy?.takerImbalance!=null;
  const candidates:SignalCandidate[]=[];
  const add=(family:SignalFamily,side:'long'|'short',structure:number,reasons:string[])=>{
    const aligned=side==='long'?longAligned:shortAligned;
    const opposing=known.some(x=>x.direction===(side==='long'?'down':'up'));
    const flow=side==='long'?flowLong:flowShort;
    const components=[{value:structure,weight:35},{value:relVol>=1.5?1:relVol>=1?0.6:0.25,weight:20}];
    const indicator=technical.latest;
    let technicalScore:number|null=null;
    if(technical.status==='ready'&&indicator&&indicator.ema9!==null&&indicator.ema21!==null&&indicator.ema55!==null&&indicator.rsi14!==null&&indicator.bollinger){
      const trendAligned=side==='long'?technical.trend==='bullish':technical.trend==='bearish';
      const trendOpposed=side==='long'?technical.trend==='bearish':technical.trend==='bullish';
      const emaScore=trendAligned?1:trendOpposed?0:0.5;
      const rsi=indicator.rsi14;
      const rsiScore=side==='long'?(rsi>=50&&rsi<=70?1:rsi>70?0.4:0.25):(rsi<=50&&rsi>=30?1:rsi<30?0.4:0.25);
      const bb=indicator.bollinger;
      const bbScore=side==='long'?(last.close>=bb.middle&&last.close<=bb.upper?1:last.close>bb.upper?0.4:0.25):(last.close<=bb.middle&&last.close>=bb.lower?1:last.close<bb.lower?0.4:0.25);
      technicalScore=emaScore*0.45+rsiScore*0.35+bbScore*0.2;
      components.push({value:technicalScore,weight:15});
    }
    if(known.length)components.push({value:aligned?1:opposing?0:0.5,weight:energy?.oiAligned?15:25});
    if(flowKnown)components.push({value:flow?1:0,weight:20});
    if(energy?.oiAligned&&energy.oiChangePct!==null)components.push({value:energy.oiChangePct>0.2?0.8:0.5,weight:10});
    const swing=bars.slice(-7,-1);
    const priorAtr=atr(bars.slice(0,-1));
    const lastRange=Math.max(last.high-last.low,Math.abs(last.high-prior.close),Math.abs(last.low-prior.close));
    const rangeSpike=priorAtr!==null&&lastRange>priorAtr*3;
    const energyOpposes=Boolean(energy&&(side==='long'?energy.direction==='down':energy.direction==='up'));
    const energyMoveLimit=input.interval==='5m'?8:12;
    const energyMoveSpike=energy?.priceChangePct!==null&&energy?.priceChangePct!==undefined&&Math.abs(energy.priceChangePct)>energyMoveLimit;
    const invalidationPrice=side==='long'?Math.min(...swing.map(b=>b.low)):Math.max(...swing.map(b=>b.high));
    const triggerPrice=last.close;
    const risk=Math.abs(triggerPrice-invalidationPrice);
    if(!risk||!Number.isFinite(risk))return;
    const rawTarget=side==='long'?triggerPrice+Math.max(risk*2,atrValue):triggerPrice-Math.max(risk*2,atrValue);
    const opposingZone=side==='long'?levels?.resistance:levels?.support;
    const zoneRoom=opposingZone?(side==='long'?opposingZone.low-triggerPrice:triggerPrice-opposingZone.high):null;
    const roomToOpposingZoneR=zoneRoom===null?null:zoneRoom/risk;
    const targetPrice=opposingZone&&zoneRoom!==null&&zoneRoom>0
      ?(side==='long'?Math.min(rawTarget,opposingZone.low):Math.max(rawTarget,opposingZone.high)):rawTarget;
    const riskReward=Math.abs(targetPrice-triggerPrice)/risk;
    const zoneRoomAdequate=roomToOpposingZoneR===null||roomToOpposingZoneR>=2;
    if(opposingZone)components.push({value:zoneRoomAdequate?1:0.25,weight:15});
    const weightedEvidence=components.reduce((s,x)=>s+x.value*x.weight,0);
    const coveragePct=components.reduce((s,x)=>s+x.weight,0);
    // Normalize available evidence to 0–100; report coverage separately so missing feeds are never hidden.
    const score=coveragePct>0?Math.round(weightedEvidence/coveragePct*100):0;
    const warnings:string[]=[];
    if(!known.length)warnings.push('缺少可用高周期方向数据；评分覆盖度下降。');
    const uncertainHigher=higherDirections.filter(item=>item.direction==='unknown'||item.direction==='flat');
    if(uncertainHigher.length)warnings.push(`高周期${uncertainHigher.map(item=>item.interval).join('/')}方向尚未明确；不作为有效方向确认。`);
    if(technicalScore===null)warnings.push('EMA9/21/55、RSI14或布林带数据不足；技术指标未参与评分。');
    else warnings.push(`技术指标评分已纳入：EMA趋势${technical.trend==='bullish'?'偏多':technical.trend==='bearish'?'偏空':'混合'}，RSI14 ${indicator!.rsi14!.toFixed(1)}，布林带位置已评估。`);
    if(!opposingZone)warnings.push(side==='long'?'未识别到当前及高周期上方多次确认的压力区域；仅保留观察候选，不允许升级为入场。':'未识别到当前及高周期下方多次确认的支撑区域；仅保留观察候选，不允许升级为入场。');
    if(!levels.support&&!levels.resistance)warnings.push('当前及高周期支撑压力样本不足；仅保留观察候选，不允许升级为入场。');
    else if(!zoneRoomAdequate)warnings.push(`前方${side==='long'?'压力':'支撑'}区域距离仅${roomToOpposingZoneR!.toFixed(2)}R，空间不足，候选已过滤。`);
    if(energyOpposes)warnings.push('5/15分钟综合能量方向与候选方向相反；候选已过滤。');
    if(energy&&energy.direction==='mixed')warnings.push('短周期能量方向混合，趋势确认不足。');
    if(energyMoveSpike)warnings.push(`短周期5根K线价格变化超过${energyMoveLimit}%；疑似异常波动，候选已过滤。`);
    if(rangeSpike)warnings.push('最新单根K线真实波幅超过此前ATR的3倍；疑似异常波动，候选已过滤。');
    if(!energy)warnings.push('合约能量数据不可用；当前候选仅使用现货K线和高周期结构。');
    if(!flowKnown)warnings.push('缺少主动买卖流；未以K线颜色代替。');
    if(energy&&!energy.oiAligned)warnings.push('OI数据缺失或时间未对齐；未参与评分。');
    if(input.fundingRate===undefined||input.fundingRate===null)warnings.push('资金费率暂不可用；未作为过滤条件。');
    if(opposing)warnings.push('至少一个高周期方向与候选方向冲突。');
    if(relVol<1)warnings.push('成交量低于近期基准。');
    if(input.fundingRate!==undefined&&input.fundingRate!==null&&side==='long'&&input.fundingRate>=0.0005)warnings.push('永续资金费率偏正，注意多头拥挤及持仓成本。');
    if(input.fundingRate!==undefined&&input.fundingRate!==null&&side==='short'&&input.fundingRate<=-0.0005)warnings.push('永续资金费率偏负，注意空头拥挤及持仓成本。');
    const minRR=Math.max(2,input.minRiskReward??2);
    const sideDirection=side==='long'?'up':'down';
    const higherConfirmed=higherDirections.length>=2&&higherDirections.every(item=>item.direction===sideDirection);
    const energyConfirmed=Boolean(energy&&energy.direction===sideDirection&&flowKnown&&flow&&energy.oiAligned&&energy.oiChangePct!==null);
    const technicalConfirmed=Boolean(technical.status==='ready'&&technical.trend===(side==='long'?'bullish':'bearish')
      &&indicator?.rsi14!==null&&indicator?.rsi14!==undefined
      &&(side==='long'?indicator.rsi14>=50&&indicator.rsi14<=70:indicator.rsi14>=30&&indicator.rsi14<=50));
    const levelConfirmed=Boolean(opposingZone&&roomToOpposingZoneR!==null&&roomToOpposingZoneR>=2);
    const riskConfirmed=riskReward+1e-9>=minRR;
    const evidenceConfirmed=score>=75&&coveragePct>=80;
    const regimeConfirmed=marketRegimeAllowsSide(marketRegime,side);
    if(marketRegime.status!=='ready')warnings.push('市场环境样本不足，无法确认趋势状态；禁止升级为有效交易候选。');
    else if(marketRegime.state==='volatile')warnings.push('市场处于极端波动环境；按本金保护规则暂停新交易。');
    else if(marketRegime.state==='range')warnings.push('市场处于震荡环境；趋势策略不交易，等待区间有效突破。');
    else if(marketRegime.state==='transition')warnings.push('市场处于趋势转换环境；方向优势不足，暂不交易。');
    else if(marketRegime.direction!==side)warnings.push(`市场主趋势方向为${marketRegime.direction==='long'?'多头':'空头'}，与候选方向相反；候选已过滤。`);
    // Each emitted family is already confirmed by the latest completed candle.
    // Entry readiness is determined by the signal's own market/risk gates, never by the legacy forecast journal.
    const entryStatus:SignalCandidate['entryStatus']=regimeConfirmed&&higherConfirmed&&energyConfirmed&&technicalConfirmed&&levelConfirmed&&riskConfirmed&&evidenceConfirmed&&
      !opposing&&!energyOpposes&&!energyMoveSpike&&!rangeSpike?'ready':known.length?'waiting':'observe';
    if(!higherConfirmed)warnings.push('至少需要两个已确认且同向的高周期方向；当前不可标记为可以入场。');
    if(!energyConfirmed)warnings.push('合约能量、主动买卖流及时间对齐的OI尚未全部确认；当前不可标记为可以入场。');
    if(!technicalConfirmed)warnings.push('EMA趋势与RSI尚未同时确认候选方向；当前不可标记为可以入场。');
    if(!levelConfirmed)warnings.push('前方关键支撑/压力及至少2R空间尚未确认；当前不可标记为可以入场。');
    if(!riskConfirmed)warnings.push('结构风险回报未达到最低要求；当前不可标记为可以入场。');
    if(!evidenceConfirmed)warnings.push('证据评分或覆盖度不足；当前不可标记为可以入场。');
    candidates.push({id:[input.symbol,input.interval,family,last.time,side].join(':'),symbol:input.symbol,interval:input.interval,family,side,score,coveragePct,triggerPrice,invalidationPrice,targetPrice,riskReward,entryStatus,marketRegime,
      nearestSupport:levels.support?{low:levels.support.low,high:levels.support.high,touches:levels.support.touches,distancePct:(triggerPrice-levels.support.high)/triggerPrice*100,timeframe:supportTimeframe??input.interval}:null,
      nearestResistance:levels.resistance?{low:levels.resistance.low,high:levels.resistance.high,touches:levels.resistance.touches,distancePct:(levels.resistance.low-triggerPrice)/triggerPrice*100,timeframe:resistanceTimeframe??input.interval}:null,
      roomToOpposingZoneR,...(energy?{takerImbalance:energy.takerImbalance,oiChangePct:energy.oiChangePct}:{}),...(input.fundingRate!==undefined?{fundingRate:input.fundingRate}:{}),...(input.derivativeVenue?{derivativeVenue:input.derivativeVenue}:{}),asOf:last.time,reasons,warnings,status:!regimeConfirmed||opposing||energyOpposes||energyMoveSpike||rangeSpike||!zoneRoomAdequate||riskReward+1e-9<minRR?'filtered':'watch'});
  };
  const closes=bars.map(b=>b.close),fast=ema(closes,8),slow=ema(closes,20);
  if(fast!==null&&slow!==null&&relVol>=1.2){
    if(last.close>prior.close&&last.close>fast&&fast>slow&&(!flowKnown||flowLong))add('momentum-burst','long',1,['收盘价位于EMA8上方且EMA8高于EMA20。','最近5根成交量较20根基准放大。']);
    if(last.close<prior.close&&last.close<fast&&fast<slow&&(!flowKnown||flowShort))add('momentum-burst','short',1,['收盘价位于EMA8下方且EMA8低于EMA20。','最近5根成交量较20根基准放大。']);
  }
  const pullback=bars.slice(-4,-1);
  if(fast!==null&&slow!==null){
    if(fast>slow&&pullback.some(b=>b.low<=fast*1.003)&&last.close>fast&&last.close>last.open)add('trend-pullback','long',0.9,['高低点回踩EMA8附近后，最新已收盘K线重新站回EMA8。']);
    if(fast<slow&&pullback.some(b=>b.high>=fast*0.997)&&last.close<fast&&last.close<last.open)add('trend-pullback','short',0.9,['反弹触及EMA8附近后，最新已收盘K线重新跌回EMA8下方。']);
  }
  const range=bars.slice(-21,-1),rangeHigh=Math.max(...range.map(b=>b.high)),rangeLow=Math.min(...range.map(b=>b.low));
  if(prior.close>rangeHigh&&last.low<=rangeHigh*1.003&&last.close>rangeHigh&&last.close>last.open&&relVol>=1)add('breakout-retest','long',1,['前一根已收盘K线突破近20根区间高点。','最新已收盘K线回踩边界并收在边界上方。']);
  if(prior.close<rangeLow&&last.high>=rangeLow*0.997&&last.close<rangeLow&&last.close<last.open&&relVol>=1)add('breakout-retest','short',1,['前一根已收盘K线跌破近20根区间低点。','最新已收盘K线反抽边界失败并收在边界下方。']);
  return candidates.sort((a,b)=>b.score-a.score||b.riskReward-a.riskReward);
}


export interface RankedShortTermCandidate extends SignalCandidate {
  freshness:'fresh'|'stale';
  ageSeconds:number;
  priorityScore:number;
}

/** Sort observations by evidence quality and freshness, not expected return.
 * This score is a triage index, never a win probability or trading signal. */
export function rankShortTermCandidates(candidates:SignalCandidate[],nowMs=Date.now()):RankedShortTermCandidate[] {
  return candidates.map(candidate=>{
    const ageSeconds=Math.max(0,nowMs/1000-candidate.asOf);
    const intervalSeconds=candidate.interval==='5m'?300:900;
    const freshness:RankedShortTermCandidate['freshness']=ageSeconds<=intervalSeconds*2?'fresh':'stale';
    const freshnessScore=freshness==='fresh'?20:0;
    const priorityScore=Math.round(candidate.score*0.55+candidate.coveragePct*0.25+freshnessScore);
    return {...candidate,entryStatus:candidate.entryStatus==='ready'&&freshness==='stale'?'waiting':candidate.entryStatus,freshness,ageSeconds,priorityScore};
  }).sort((a,b)=>
    Number(b.freshness==='fresh')-Number(a.freshness==='fresh')
    ||Number(b.status==='watch')-Number(a.status==='watch')
    ||b.priorityScore-a.priorityScore
    ||b.riskReward-a.riskReward
    ||a.symbol.localeCompare(b.symbol));
}
