export interface SpotArchiveResult {stored:boolean;reason?:string}
export interface SpotArchiveRead {rows:Array<{source:string;asOf:number;[key:string]:unknown}>;reason:string}
export function createSpotFlowArchive(options?:{
  filename?:string;now?:()=>number;maxRows?:number
}):{
  append(input:unknown):SpotArchiveResult;
  read(query:{symbol:string;source:'Binance'|'OKX';before:number;limit?:number}):SpotArchiveRead;
  close():void;
};
