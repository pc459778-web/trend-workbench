export type RiskDirection = 'LONG' | 'SHORT' | 'NEUTRAL';
export interface RiskGateResult {
  status: 'PASS' | 'BLOCKED' | 'NOT_APPLICABLE';
  direction: RiskDirection;
  entryReference: number | null;
  stopReference: number | null;
  targetReference: number | null;
  riskReward: number | null;
  stopDistanceAtr: number | null;
  reasons: string[];
  disclaimer: string;
}
type RiskCandle = { high:number; low:number; close:number };
const blocked=(reason:string):RiskGateResult=>({status:'BLOCKED',direction:'NEUTRAL',entryReference:null,stopReference:null,targetReference:null,riskReward:null,stopDistanceAtr:null,reasons:[reason],disclaimer:'仅为保守研究过滤，不是入场、止损或止盈指令。'});
export function evaluateRiskGate(direction:RiskDirection,candles:RiskCandle[],minimumRiskReward=2,maximumStopAtr=2):RiskGateResult {
  if(direction==='NEUTRAL')return {status:'NOT_APPLICABLE',direction,entryReference:null,stopReference:null,targetReference:null,riskReward:null,stopDistanceAtr:null,reasons:['模型未形成方向，不进行方向性风险评估。'],disclaimer:'仅为保守研究过滤，不是入场、止损或止盈指令。'};
  if(!Number.isFinite(minimumRiskReward)||!Number.isFinite(maximumStopAtr)||maximumStopAtr<=0)return blocked('风控参数无效，独立风控否决方向性结论。');
  const effectiveMinimumRiskReward=Math.max(2,minimumRiskReward);
  if(!Array.isArray(candles)||candles.length<35)return blocked('已收盘K线不足35根，独立风控否决方向性结论。');
  const valid=candles.every(c=>Number.isFinite(c.high)&&Number.isFinite(c.low)&&Number.isFinite(c.close)&&c.low>0&&c.high>=c.low&&c.close>=c.low&&c.close<=c.high);
  if(!valid)return blocked('K线价格结构无效，独立风控否决方向性结论。');
  const entry=candles.at(-1)!.close, prior=candles.slice(-21,-1), ranges=candles.slice(-15).map((c,i)=> {
    const previous=candles[candles.length-16+i]?.close??c.close;
    return Math.max(c.high-c.low,Math.abs(c.high-previous),Math.abs(c.low-previous));
  });
  const atr=ranges.reduce((a,b)=>a+b,0)/ranges.length;
  if(!Number.isFinite(atr)||atr<=0||entry<=0)return blocked('ATR或参考价格不可用，独立风控否决方向性结论。');
  const support=Math.min(...prior.map(c=>c.low)),resistance=Math.max(...prior.map(c=>c.high)),buffer=atr*.1;
  const stop=direction==='LONG'?support-buffer:resistance+buffer;
  const target=direction==='LONG'?resistance:support;
  const risk=direction==='LONG'?entry-stop:stop-entry;
  const reward=direction==='LONG'?target-entry:entry-target;
  if(risk<=0||reward<=0)return blocked('最近20根已收盘K线未提供合理的止损与目标空间，独立风控否决方向性结论。');
  const rr=reward/risk,stopAtr=risk/atr;
  const reasons=['参考风险回报比 '+rr.toFixed(2)+':1（最低要求 '+effectiveMinimumRiskReward+':1）','参考止损距离 '+stopAtr.toFixed(2)+' ATR（最高允许 '+maximumStopAtr+' ATR）','参考支撑 '+support+'；参考压力 '+resistance];
  if(rr+1e-9<effectiveMinimumRiskReward)return {...blocked('参考风险回报比不足，独立风控否决方向性结论。'),entryReference:entry,stopReference:stop,targetReference:target,riskReward:Number(rr.toFixed(3)),stopDistanceAtr:Number(stopAtr.toFixed(3)),reasons};
  if(stopAtr>maximumStopAtr)return {...blocked('参考止损距离过大，独立风控否决方向性结论。'),entryReference:entry,stopReference:stop,targetReference:target,riskReward:Number(rr.toFixed(3)),stopDistanceAtr:Number(stopAtr.toFixed(3)),reasons};
  return {status:'PASS',direction,entryReference:entry,stopReference:stop,targetReference:target,riskReward:Number(rr.toFixed(3)),stopDistanceAtr:Number(stopAtr.toFixed(3)),reasons,disclaimer:'通过基础风险过滤不代表交易信号；仍须通过原策略、行情质量和人工复核。'};
}
