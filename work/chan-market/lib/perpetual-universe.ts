export interface PerpetualUniverseCandidate {
  symbol:string;
  quoteVolume24h:number;
  priceChangePct24h:number;
  tradeCount24h:number;
  rank:number;
  asOf:number;
  warnings:string[];
}
type Fetcher=(url:string,init?:RequestInit)=>Promise<Response>;
type ExchangeInfo={symbols?:unknown[]};
type Ticker={symbol?:unknown;quoteVolume?:unknown;priceChangePercent?:unknown;count?:unknown;closeTime?:unknown};
const number=(value:unknown)=>typeof value==='string'&&value.trim()!==''?Number(value):typeof value==='number'?value:NaN;
const positive=(value:number)=>Number.isFinite(value)&&value>0;

/** Read-only Binance USDⓈ-M universe scan. It never adds symbols to a user's watchlist. */
export function createBinancePerpetualUniverseScanner(fetcher:Fetcher=(url,init)=>fetch(url,init),now:()=>number=Date.now){
  return async function scan(options:{limit?:number;minQuoteVolume24h?:number;minTrades24h?:number}={}):Promise<PerpetualUniverseCandidate[]>{
    const requestedLimit=options.limit??100;
    if(!Number.isFinite(requestedLimit)||requestedLimit<1)throw new RangeError('合约扫描数量限制无效。');
    const limit=Math.max(1,Math.min(100,Math.floor(requestedLimit)));
    const minVolume=options.minQuoteVolume24h??10_000_000;
    const minTrades=options.minTrades24h??500;
    if(!Number.isFinite(minVolume)||minVolume<0||!Number.isFinite(minTrades)||minTrades<0)throw new RangeError('合约扫描门槛无效。');
    const request=async(url:string)=>{
      const response=await fetcher(url,{method:'GET',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(7000),headers:{Accept:'application/json'}});
      if(!response.ok)throw new Error('Binance合约扫描请求失败：HTTP '+response.status);
      return response.json() as Promise<unknown>;
    };
    const [infoPayload,tickerPayload]=await Promise.all([
      request('https://fapi.binance.com/fapi/v1/exchangeInfo'),
      request('https://fapi.binance.com/fapi/v1/ticker/24hr')
    ]);
    const info=infoPayload as ExchangeInfo;
    if(!Array.isArray(info?.symbols)||!Array.isArray(tickerPayload))throw new Error('Binance合约目录或24小时行情格式异常。');
    const eligible=new Set(info.symbols.flatMap(value=>{
      if(!value||typeof value!=='object')return [];
      const row=value as Record<string,unknown>;
      return row.status==='TRADING'&&row.contractType==='PERPETUAL'&&row.quoteAsset==='USDT'&&typeof row.symbol==='string'&&/^[A-Z0-9]{2,26}USDT$/.test(row.symbol)?[row.symbol]:[];
    }));
    const asOf=now(),seen=new Set<string>();
    const rows=(tickerPayload as Ticker[]).flatMap(row=>{
      if(typeof row?.symbol!=='string'||!eligible.has(row.symbol)||seen.has(row.symbol))return [];
      seen.add(row.symbol);
      const quoteVolume24h=number(row.quoteVolume),priceChangePct24h=number(row.priceChangePercent),tradeCount24h=number(row.count),closeTime=number(row.closeTime);
      if(!positive(quoteVolume24h)||!Number.isFinite(priceChangePct24h)||!Number.isFinite(tradeCount24h)||tradeCount24h<minTrades||quoteVolume24h<minVolume||!Number.isFinite(closeTime)||closeTime>asOf+30_000||asOf-closeTime>120_000)return [];
      return [{symbol:row.symbol,quoteVolume24h,priceChangePct24h,tradeCount24h,rank:0,asOf:closeTime,warnings:[]}];
    }).sort((a,b)=>b.quoteVolume24h-a.quoteVolume24h||Math.abs(b.priceChangePct24h)-Math.abs(a.priceChangePct24h)||a.symbol.localeCompare(b.symbol)).slice(0,limit);
    return rows.map((row,index)=>({...row,rank:index+1}));
  };
}
export const scanBinanceUsdtPerpetuals=createBinancePerpetualUniverseScanner();
