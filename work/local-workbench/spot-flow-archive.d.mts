export interface ArchivedSpotSnapshot {
  symbol:string;source:'Binance'|'OKX';asOf:number;
  flow:null|{
    buy:number;sell:number;count:number;firstTime:number;lastTime:number;windowSeconds:60;limited:boolean;
    buckets:Array<{start:number;buy:number;sell:number}>;
    largest:{time:number;side:'buy'|'sell';amount:number;price:number};
  };
  book:null|{
    bid:number;ask:number;bestBid:number;bestAsk:number;bids:number;asks:number;bandBps:25;observedAt:number;limited:boolean;
  };
  lastTrade:null|{id:string;time:number;price:number};
}
export interface SpotArchiveResult {stored:boolean;reason?:string}
export interface SpotArchiveRead {rows:ArchivedSpotSnapshot[];reason:string}
export function createSpotFlowArchive(options?:{
  filename?:string;now?:()=>number;maxRows?:number
}):{
  append(input:unknown):SpotArchiveResult;
  read(query:{symbol:string;source:'Binance'|'OKX';before:number;limit?:number}):SpotArchiveRead;
  close():void;
};
