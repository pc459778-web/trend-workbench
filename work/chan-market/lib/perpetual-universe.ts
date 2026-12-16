export interface PerpetualUniverseCandidate {
  symbol:string;
  quoteVolume24h:number;
  priceChangePct24h:number;
  tradeCount24h:number;
  spreadBps:number;
  bidNotionalUsdt:number;
  askNotionalUsdt:number;
  rank:number;
  asOf:number;
  warnings:string[];
}
type Fetcher=(url:string,init?:RequestInit)=>Promise<Response>;
type ExchangeInfo={symbols?:unknown[]};
type Ticker={symbol?:unknown;quoteVolume?:unknown;priceChangePercent?:unknown;count?:unknown;closeTime?:unknown};
type BookTicker={symbol?:unknown;bidPrice?:unknown;bidQty?:unknown;askPrice?:unknown;askQty?:unknown;time?:unknown};
const number=(value:unknown)=>typeof value==='string'&&value.trim()!==''?Number(value):typeof value==='number'?value:NaN;
const positive=(value:number)=>Number.isFinite(value)&&value>0;

/** Read-only Binance USDⓈ-M universe scan. It never adds symbols to a user's watchlist. */
export function createBinancePerpetualUniverseScanner(fetcher:Fetcher=(url,init)=>fetch(url,init),now:()=>number=Date.now){
  return async function scan(options:{limit?:number;minQuoteVolume24h?:number;minTrades24h?:number;maxSpreadBps?:number;maxAbsPriceChangePct24h?:number}={}):Promise<PerpetualUniverseCandidate[]>{
    const requestedLimit=options.limit??100;
    if(!Number.isFinite(requestedLimit)||requestedLimit<1)throw new RangeError('合约扫描数量限制无效。');
    const limit=Math.max(1,Math.min(100,Math.floor(requestedLimit)));
    const minVolume=options.minQuoteVolume24h??10_000_000;
    const minTrades=options.minTrades24h??500;
    const maxSpreadBps=options.maxSpreadBps??30;
    const maxAbsPriceChangePct24h=options.maxAbsPriceChangePct24h??50;
    if(!Number.isFinite(minVolume)||minVolume<0||!Number.isFinite(minTrades)||minTrades<0||!Number.isFinite(maxSpreadBps)||maxSpreadBps<=0||!Number.isFinite(maxAbsPriceChangePct24h)||maxAbsPriceChangePct24h<=0)throw new RangeError('合约扫描门槛无效。');
    const request=async(url:string)=>{
      const response=await fetcher(url,{method:'GET',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(7000),headers:{Accept:'application/json'}});
      if(!response.ok)throw new Error('Binance合约扫描请求失败：HTTP '+response.status);
      return response.json() as Promise<unknown>;
    };
    const [infoPayload,tickerPayload,bookPayload]=await Promise.all([
      request('https://fapi.binance.com/fapi/v1/exchangeInfo'),
      request('https://fapi.binance.com/fapi/v1/ticker/24hr'),
      request('https://fapi.binance.com/fapi/v1/ticker/bookTicker')
    ]);
    const info=infoPayload as ExchangeInfo;
    if(!Array.isArray(info?.symbols)||!Array.isArray(tickerPayload)||!Array.isArray(bookPayload))throw new Error('Binance合约目录、24小时行情或盘口格式异常。');
    const eligible=new Set(info.symbols.flatMap(value=>{
      if(!value||typeof value!=='object')return [];
      const row=value as Record<string,unknown>;
      return row.status==='TRADING'&&row.contractType==='PERPETUAL'&&row.quoteAsset==='USDT'&&typeof row.symbol==='string'&&/^[A-Z0-9]{2,26}USDT$/.test(row.symbol)?[row.symbol]:[];
    }));
    const asOf=now(),seen=new Set<string>(),books=new Map<string,BookTicker>();
    for(const row of bookPayload as BookTicker[]){if(typeof row?.symbol==='string'&&!books.has(row.symbol))books.set(row.symbol,row);}
    const rows=(tickerPayload as Ticker[]).flatMap(row=>{
      if(typeof row?.symbol!=='string'||!eligible.has(row.symbol)||seen.has(row.symbol))return [];
      const quoteVolume24h=number(row.quoteVolume),priceChangePct24h=number(row.priceChangePercent),tradeCount24h=number(row.count),closeTime=number(row.closeTime);
      const book=books.get(row.symbol),bid=number(book?.bidPrice),bidQty=number(book?.bidQty),ask=number(book?.askPrice),askQty=number(book?.askQty),bookTime=number(book?.time);
      if(!positive(quoteVolume24h)||!Number.isFinite(priceChangePct24h)||!Number.isFinite(tradeCount24h)||!Number.isFinite(closeTime)||closeTime>asOf+30_000||asOf-closeTime>120_000||!positive(bid)||!positive(bidQty)||!positive(ask)||!positive(askQty)||ask<bid||!Number.isFinite(bookTime)||bookTime>asOf+30_000||asOf-bookTime>15_000)return [];
      const mid=(bid+ask)/2,spreadBps=(ask-bid)/mid*10_000;
      if(!Number.isFinite(spreadBps)||spreadBps>maxSpreadBps)return [];
      // The first structurally valid, fresh ticker row owns the symbol. Do not
      // let a later duplicate bypass liquidity thresholds with a different value.
      seen.add(row.symbol);
      if(tradeCount24h<minTrades||quoteVolume24h<minVolume||Math.abs(priceChangePct24h)>maxAbsPriceChangePct24h)return [];
      return [{symbol:row.symbol,quoteVolume24h,priceChangePct24h,tradeCount24h,spreadBps,bidNotionalUsdt:bid*bidQty,askNotionalUsdt:ask*askQty,rank:0,asOf:Math.min(closeTime,bookTime),warnings:[]}];
    }).sort((a,b)=>b.quoteVolume24h-a.quoteVolume24h||Math.abs(b.priceChangePct24h)-Math.abs(a.priceChangePct24h)||a.symbol.localeCompare(b.symbol)).slice(0,limit);
    return rows.map((row,index)=>({...row,rank:index+1}));
  };
}
export function createCachedPerpetualUniverseScanner(
  scanner=createBinancePerpetualUniverseScanner(),
  ttlMs=15_000,
  now:()=>number=Date.now
){
  if(!Number.isFinite(ttlMs)||ttlMs<1)throw new RangeError('合约扫描缓存时长无效。');
  const cache=new Map<string,{expiresAt:number;rows:PerpetualUniverseCandidate[]}>();
  const pending=new Map<string,Promise<PerpetualUniverseCandidate[]>>();
  return async function scanCached(options:{limit?:number;minQuoteVolume24h?:number;minTrades24h?:number;maxSpreadBps?:number;maxAbsPriceChangePct24h?:number}={}){
    const key=JSON.stringify({
      limit:options.limit??100,
      minQuoteVolume24h:options.minQuoteVolume24h??10_000_000,
      minTrades24h:options.minTrades24h??500,
      maxSpreadBps:options.maxSpreadBps??30,
      maxAbsPriceChangePct24h:options.maxAbsPriceChangePct24h??50
    });
    const cached=cache.get(key);
    if(cached&&cached.expiresAt>now())return cached.rows.map(row=>({...row,warnings:[...row.warnings]}));
    let request=pending.get(key);
    if(!request){
      request=scanner(options).then(rows=>{
        cache.set(key,{expiresAt:now()+ttlMs,rows});
        return rows;
      }).finally(()=>pending.delete(key));
      pending.set(key,request);
    }
    return (await request).map(row=>({...row,warnings:[...row.warnings]}));
  };
}
export const scanBinanceUsdtPerpetuals=createCachedPerpetualUniverseScanner();
