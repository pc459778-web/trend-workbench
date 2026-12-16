import {classifySpotFlowRegime,type SpotFlowRegime} from './spot-flow-regime.ts';
export interface SpotFlowDivergenceRow {
  symbol:string;source:'Binance'|'OKX';asOf:number;
  flow:{buy:number;sell:number;limited?:boolean}|null;
  book:{bid:number;ask:number;limited?:boolean}|null;
  lastTrade:{time:number;price:number}|null;
}
export interface SpotFlowDivergenceCandidate {
  asOf:number;price:number;direction:'bullish'|'bearish';regime?:SpotFlowRegime;priceChangePct:number;
  takerBuyShare:number;bidDepthShare:number;reason:string;
}
export interface SpotFlowDivergenceAssessment {
  state:'ready'|'insufficient'|'unavailable';
  count:number;bullishCandidates:number;bearishCandidates:number;
  latest:SpotFlowDivergenceCandidate|null;candidates:SpotFlowDivergenceCandidate[];reason:string;
}
const finite=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n);
/**
 * Conservative historical spot-flow/price divergence candidates.
 * Compares adjacent snapshots only; no interpolation or future observations.
 * The 60s flow windows overlap, so candidates are exploratory evidence, not independent events.
 */
export function evaluateSpotFlowDivergence(
  rows:readonly SpotFlowDivergenceRow[],
  options:{symbol:string;source:'Binance'|'OKX';now:number;maxGapSeconds?:number;minShareChange?:number;flatMovePct?:number}
):SpotFlowDivergenceAssessment {
  const empty=(state:SpotFlowDivergenceAssessment['state'],reason:string):SpotFlowDivergenceAssessment=>({
    state,count:Array.isArray(rows)?rows.length:0,bullishCandidates:0,bearishCandidates:0,latest:null,candidates:[],reason
  });
  const maxGap=options.maxGapSeconds??15,shareChange=options.minShareChange??0.03,flatMove=options.flatMovePct??0.05;
  if(!Array.isArray(rows)||!finite(options.now)||options.now<=0||!options.symbol||
    !['Binance','OKX'].includes(options.source)||!finite(maxGap)||maxGap<=0||
    !finite(shareChange)||shareChange<=0||shareChange>=0.5||!finite(flatMove)||flatMove<0)
    return empty('unavailable','背离分析参数无效。');
  if(rows.some(row=>!row||row.symbol!==options.symbol||row.source!==options.source||
    !finite(row.asOf)||row.asOf<=0||row.asOf>options.now||!row.flow||!row.book||!row.lastTrade||
    ![row.flow?.buy,row.flow?.sell,row.book?.bid,row.book?.ask,row.lastTrade?.time,row.lastTrade?.price].every(finite)||
    row.flow.buy<0||row.flow.sell<0||row.flow.buy+row.flow.sell<=0||
    row.book.bid<0||row.book.ask<0||row.book.bid+row.book.ask<=0||
    row.lastTrade.price<=0||row.lastTrade.time>row.asOf+1.5||row.lastTrade.time<=0||
    row.flow.limited===true||row.book.limited===true))
    return empty('unavailable','快照存在缺失、截断、未来或无效字段；不补造背离证据。');
  for(let i=1;i<rows.length;i++){
    if(rows[i].asOf<=rows[i-1].asOf||rows[i].lastTrade!.time<rows[i-1].lastTrade!.time)
      return empty('unavailable','快照或成交时间未严格递增。');
    if(rows[i].asOf-rows[i-1].asOf>maxGap)
      return empty('unavailable','相邻快照间隔过大；无法判断连续的价格与资金力量变化。');
  }
  if(rows.length<3)return empty('insufficient','至少需要三条连续、完整的现货快照。');
  const candidates:SpotFlowDivergenceCandidate[]=[];
  for(let i=1;i<rows.length;i++){
    const prev=rows[i-1],current=rows[i],a=prev.flow!.buy/(prev.flow!.buy+prev.flow!.sell),
      b=current.flow!.buy/(current.flow!.buy+current.flow!.sell),
      depth=current.book!.bid/(current.book!.bid+current.book!.ask),
      priceChangePct=(current.lastTrade!.price/prev.lastTrade!.price-1)*100;
    if(b>=0.55&&b-a>=shareChange&&priceChangePct<=flatMove&&depth<=0.48){
      candidates.push({asOf:current.asOf,price:current.lastTrade!.price,direction:'bullish',regime:classifySpotFlowRegime(rows,i),priceChangePct,takerBuyShare:b,bidDepthShare:depth,
        reason:'主动买入占比明显增强，但价格未同步上行，且可见卖盘深度偏强；疑似买方吸收候选。'});
    }else if(b<=0.45&&a-b>=shareChange&&priceChangePct>=-flatMove&&depth>=0.52){
      candidates.push({asOf:current.asOf,price:current.lastTrade!.price,direction:'bearish',regime:classifySpotFlowRegime(rows,i),priceChangePct,takerBuyShare:b,bidDepthShare:depth,
        reason:'主动卖出占比明显增强，但价格未同步下行，且可见买盘深度偏强；疑似卖方吸收候选。'});
    }
  }
  return {state:'ready',count:rows.length,bullishCandidates:candidates.filter(x=>x.direction==='bullish').length,
    bearishCandidates:candidates.filter(x=>x.direction==='bearish').length,latest:candidates.at(-1)??null,candidates,
    reason:candidates.length?'发现价格与现货力量背离候选；重叠60秒成交窗口并非独立事件，需观察后续价格确认。':'连续样本中未达到保守背离阈值。'};
}
