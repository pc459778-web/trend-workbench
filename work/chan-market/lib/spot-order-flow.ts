import type { BattleSnapshot } from './battle-tape.ts';

export type SpotOrderFlowState='aligned'|'divergent'|'weak'|'unavailable';
export type SpotOrderFlowDirection='long'|'short'|'neutral';
export type SpotAbsorption='buyer_absorption'|'seller_absorption'|'none'|'unavailable';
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
  directionalBuckets:number;
  totalBuckets:number;
  absorption:SpotAbsorption;
  reason:string;
}

/**
 * Read-only alignment check between actual spot taker prints and visible near-mid
 * spot depth. It is not derivatives flow, a complete order book, or a trade signal.
 */
export function flowSideFor(buy:number,sell:number):SpotOrderFlowDirection {
  const share=buy/(buy+sell);return share>=0.55?'long':share<=0.45?'short':'neutral';
}

export function evaluateSpotOrderFlow(snapshot:BattleSnapshot|null|undefined,now:number):SpotOrderFlowAssessment {
  const unavailable=(reason:string):SpotOrderFlowAssessment=>({
    version:'spot-order-flow-v1',state:'unavailable',direction:'neutral',source:null,
    asOf:Number.isFinite(now)?now:0,takerBuyShare:null,bidDepthShare:null,spreadBps:null,
    sample:'unavailable',directionalBuckets:0,totalBuckets:0,absorption:'unavailable',reason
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
  const buckets=flow.buckets;
  if(!Array.isArray(buckets)||buckets.length!==6||buckets.some(b=>!Number.isFinite(b.buy)||!Number.isFinite(b.sell)||b.buy<0||b.sell<0||b.buy+b.sell<=0))
    return unavailable('60秒成交分桶不完整或无效。');
  const directionalBuckets=buckets.filter(b=>{
    const share=b.buy/(b.buy+b.sell);
    return takerBuyShare>=0.55?share>=0.55:takerBuyShare<=0.45?share<=0.45:false;
  }).length;
  const totalBuckets=buckets.length;
  const lastTrade=snapshot.lastTrade;
  let absorption:SpotAbsorption='unavailable';
  if(lastTrade&&flow.largest&&[lastTrade.time,lastTrade.price,flow.largest.time,flow.largest.price,flow.largest.amount].every(Number.isFinite)&&
    lastTrade.price>0&&flow.largest.price>0&&flow.largest.amount>0&&['buy','sell'].includes(flow.largest.side)&&flow.largest.time<=flow.lastTime&&
    lastTrade.time>=flow.largest.time+2&&lastTrade.time>=flow.lastTime&&lastTrade.time<=snapshot.asOf+1.5&&now-lastTrade.time<=15){
    absorption='none';
    if(flowSideFor(flow.buy,flow.sell)==='long'&&flow.largest.side==='buy'&&
      bidDepthShare<=0.48&&lastTrade.price<=flow.largest.price) absorption='buyer_absorption';
    if(flowSideFor(flow.buy,flow.sell)==='short'&&flow.largest.side==='sell'&&
      bidDepthShare>=0.52&&lastTrade.price>=flow.largest.price) absorption='seller_absorption';
  }
  const flowSide=takerBuyShare>=0.55?'long':takerBuyShare<=0.45?'short':'neutral';
  const depthSide=bidDepthShare>=0.52?'long':bidDepthShare<=0.48?'short':'neutral';
  if(sample==='partial') return {version:'spot-order-flow-v1',state:'weak',direction:'neutral',source:snapshot.source,
    asOf:Math.min(snapshot.asOf,flow.lastTime,book.observedAt),takerBuyShare,bidDepthShare,spreadBps,sample,directionalBuckets,totalBuckets,absorption:'unavailable',
    reason:'成交或盘口样本被截断；保留统计但不升级为方向确认。'};
  if(flowSide!=='neutral'&&depthSide!=='neutral'&&flowSide!==depthSide){
    return {version:'spot-order-flow-v1',state:'divergent',direction:'neutral',source:snapshot.source,
      asOf:Math.min(snapshot.asOf,flow.lastTime,book.observedAt),takerBuyShare,bidDepthShare,spreadBps,sample,directionalBuckets,totalBuckets,absorption,
      reason:absorption==='buyer_absorption'?'主动买入占优，但卖盘深度偏强且价格未越过大额买单价位；疑似买方吸收，需后续确认。':absorption==='seller_absorption'?'主动卖出占优，但买盘深度偏强且价格未跌破大额卖单价位；疑似卖方吸收，需后续确认。':'主动成交方向与近价可见挂单倾斜相反，可能是吸收、撤单或短时盘口噪声；不作趋势确认。'};
  }
  if(flowSide!=='neutral'&&flowSide===depthSide&&directionalBuckets>=4){
    return {version:'spot-order-flow-v1',state:'aligned',direction:flowSide,source:snapshot.source,
      asOf:Math.min(snapshot.asOf,flow.lastTime,book.observedAt),takerBuyShare,bidDepthShare,spreadBps,sample,directionalBuckets,totalBuckets,absorption,
      reason:flowSide==='long'?`主动买入占优，买盘深度同步偏强；6个10秒分桶中${directionalBuckets}个同向。`:`主动卖出占优，卖盘深度同步偏强；6个10秒分桶中${directionalBuckets}个同向。`};
  }
  return {version:'spot-order-flow-v1',state:'weak',direction:'neutral',source:snapshot.source,
    asOf:Math.min(snapshot.asOf,flow.lastTime,book.observedAt),takerBuyShare,bidDepthShare,spreadBps,sample,directionalBuckets,totalBuckets,absorption,
    reason:`主动成交与盘口未形成持续一致方向（同向分桶${directionalBuckets}/6），暂不确认买卖力量。`};
}
