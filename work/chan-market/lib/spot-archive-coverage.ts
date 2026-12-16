export interface SpotArchiveCoverageRow {
  symbol:string;source:'Binance'|'OKX';asOf:number;
  flow?:{limited?:boolean}|null;book?:{limited?:boolean}|null;
}
export interface SpotArchiveCoverage {
  state:'insufficient'|'good'|'partial'|'sparse'|'unavailable';
  count:number;spanSeconds:number|null;medianIntervalSeconds:number|null;maxGapSeconds:number|null;
  gapCount:number;missingSlots:number;coveragePct:number|null;limitedCount:number;
  latestAgeSeconds:number|null;reason:string;
}
const finite=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n);
export function evaluateSpotArchiveCoverage(
  rows:readonly SpotArchiveCoverageRow[],options:{symbol:string;source:'Binance'|'OKX';now:number;cadenceSeconds?:number}
):SpotArchiveCoverage {
  const cadence=options.cadenceSeconds??5;
  const empty=(state:SpotArchiveCoverage['state'],reason:string):SpotArchiveCoverage=>({
    state,count:rows.length,spanSeconds:null,medianIntervalSeconds:null,maxGapSeconds:null,
    gapCount:0,missingSlots:0,coveragePct:null,limitedCount:0,latestAgeSeconds:null,reason
  });
  if(!finite(options.now)||!finite(cadence)||cadence<=0||!options.symbol||!['Binance','OKX'].includes(options.source))
    return empty('unavailable','Invalid coverage context');
  if(!Array.isArray(rows)||rows.some(row=>!row||row.symbol!==options.symbol||row.source!==options.source||
    !finite(row.asOf)||row.asOf<=0||row.asOf>options.now))
    return empty('unavailable','Mixed venue/symbol, invalid order data, or future observation');
  for(let i=1;i<rows.length;i++)if(rows[i].asOf<=rows[i-1].asOf)
    return empty('unavailable','Snapshots are not strictly chronological');
  const limitedCount=rows.filter(row=>row.flow?.limited===true||row.book?.limited===true).length;
  if(rows.length<2)return {...empty('insufficient','At least two snapshots are required'),limitedCount,
    latestAgeSeconds:rows.length?Math.max(0,options.now-rows[rows.length-1].asOf):null};
  const intervals=rows.slice(1).map((row,i)=>row.asOf-rows[i].asOf);
  const sorted=[...intervals].sort((a,b)=>a-b);
  const middle=Math.floor(sorted.length/2);
  const medianIntervalSeconds=sorted.length%2?sorted[middle]:(sorted[middle-1]+sorted[middle])/2;
  const maxGapSeconds=Math.max(...intervals);
  const gapCount=intervals.filter(gap=>gap>cadence*2).length;
  const missingSlots=intervals.reduce((sum,gap)=>sum+Math.max(0,Math.round(gap/cadence)-1),0);
  const expectedSlots=Math.max(1,Math.floor((rows.at(-1)!.asOf-rows[0].asOf)/cadence)+1);
  const coveragePct=Math.min(100,rows.length/expectedSlots*100);
  const state:SpotArchiveCoverage['state']=medianIntervalSeconds>cadence*2||coveragePct<50?'sparse':
    gapCount>0||limitedCount>0||coveragePct<90?'partial':'good';
  const latestAgeSeconds=Math.max(0,options.now-rows.at(-1)!.asOf);
  const reason=state==='good'?'Sampling cadence is reasonably continuous':
    state==='partial'?'Sampling gaps or partial source snapshots are present':
    'Sparse sampling; do not infer continuous order-flow behavior';
  return {state,count:rows.length,spanSeconds:rows.at(-1)!.asOf-rows[0].asOf,medianIntervalSeconds,
    maxGapSeconds,gapCount,missingSlots,coveragePct,limitedCount,latestAgeSeconds,reason};
}
