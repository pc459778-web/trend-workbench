import type { BattleSnapshot } from './battle-tape.ts';

export type SpotOrderFlowState='aligned'|'divergent'|'weak'|'unavailable';
export type SpotOrderFlowDirection='long'|'short'|'neutral';
export interface SpotOrderFlowAssessment {
  version:'spot-order-flow-v1';
  state:SpotOrderFlowState;
  direction:SpotOrderFlowDirection;
  source:'Binance'|'OKX'|null;
  asOf:number;
  takerBuyShare:number|null;
  bidDepthShare:number|null;
  spreadBps:number|null;
  sample:'complete'|'partial'|'unavailable';
  reason:string;
}

/**
 * Read-only alignment check between actual spot taker prints and visible near-mid
 * spot depth. It is not derivatives flow, a complete order book, or a trade signal.
 */
export function evaluateSpotOrderFlow(snapshot:BattleSnapshot|null|undefined,now:number):SpotOrderFlowAssessment {
  const unavailable=(reason:string):SpotOrderFlowAssessment=>({
    version:'spot-order-flow-v1',state:'unavailable',direction:'neutral',source:null,
    asOf:Number.isFinite(now)?now:0,takerBuyShare:null,bidDepthShare:null,spreadBps:null,
    sample:'unavailable',reason
  });
  if(!snapshot||!Number.isFinite(now)||now<=0)return unavailable('缺少现货成交或盘口快照。');
  if(!['Binance','OKX'].includes(snapshot.source)||snapshot.currency!=='USDT'||
    !Number.isFinite(snapshot.asOf)||snapshot.asOf>now+1.5||now-snapshot.asOf>15)
    return unavailable('现货来源或快照时间无效、过期。');
  const {flow,book}=snapshot;
  if(!flow||!book)return unavailable('主动成交和近价盘口必须同时可用，不能用单边数据推断资金共振。');
  if(![flow.buy,flow.sell,flow.firstTime,flow.lastTime,book.bid,book.ask,book.bestBid,book.bestAsk,book.observedAt]
    .every(Number.isFinite)||flow.buy<0||flow.sell<0||flow.buy+flow.sell<=0||
    book.bid<0||book.ask<0||book.bid+book.ask<=0||book.bestBid<=0||book.bestAsk<=book.bestBid||
    flow.firstTime>flow.lastTime||flow.lastTime>now+1.5||now-flow.lastTime>15||
    book.observedAt>now+1.5||now-book.observedAt>15||book.observedAt>snapshot.asOf+1.5)
    return unavailable('成交或盘口字段异常、时间不一致或已过期。');
  const takerBuyShare=flow.buy/(flow.buy+flow.sell);
  const bidDepthShare=book.bid/(book.bid+book.ask);
  const mid=(book.bestBid+book.bestAsk)/2;
  const spreadBps=(book.bestAsk-book.bestBid)/mid*10000;
  const sample=flow.limited||book.limited?'partial':'complete';
  const flowSide=takerBuyShare>=0.55?'long':takerBuyShare<=0.45?'short':'neutral';
  const depthSide=bidDepthShare>=0.52?'long':bidDepthShare<=0.48?'short':'neutral';
  if(flowSide!=='neutral'&&depthSide!=='neutral'&&flowSide!==depthSide){
    return {version:'spot-order-flow-v1',state:'divergent',direction:'neutral',source:snapshot.source,
      asOf:Math.min(snapshot.asOf,flow.lastTime,book.observedAt),takerBuyShare,bidDepthShare,spreadBps,sample,
      reason:'主动成交方向与近价可见挂单倾斜相反，可能是吸收、撤单或短时盘口噪声；不作趋势确认。'};
  }
  if(flowSide!=='neutral'&&flowSide===depthSide){
    return {version:'spot-order-flow-v1',state:'aligned',direction:flowSide,source:snapshot.source,
      asOf:Math.min(snapshot.asOf,flow.lastTime,book.observedAt),takerBuyShare,bidDepthShare,spreadBps,sample,
      reason:flowSide==='long'?'主动买入占优，且近价可见买盘深度同步偏强。':'主动卖出占优，且近价可见卖盘深度同步偏强。'};
  }
  return {version:'spot-order-flow-v1',state:'weak',direction:'neutral',source:snapshot.source,
    asOf:Math.min(snapshot.asOf,flow.lastTime,book.observedAt),takerBuyShare,bidDepthShare,spreadBps,sample,
    reason:'主动成交或近价盘口没有形成一致方向，暂不确认买卖力量。'};
}
