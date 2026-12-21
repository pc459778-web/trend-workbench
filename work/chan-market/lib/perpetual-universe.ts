export interface PerpetualUniverseCandidate {
  symbol:string;
  /** Exact exchange instrument ID; present for OKX results. */
  instId?:string;
  /** Exchange settlement currency; present for OKX results. */
  settleCcy?:string;
  /** Exchange contract type; present for OKX results. */
  contractType?:string;
  quoteVolume24h:number;
  priceChangePct24h:number;
  tradeCount24h:number|null;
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
    if(!Number.isInteger(requestedLimit)||requestedLimit<1||requestedLimit>1000)
      throw new RangeError('合约扫描数量限制无效。');
    const limit=requestedLimit;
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


type OkxInstrument = {
  instId?:unknown; state?:unknown; settleCcy?:unknown;
  ctType?:unknown; ctVal?:unknown; ctValCcy?:unknown; ctMult?:unknown;
};
type OkxTicker = {
  instId?:unknown; last?:unknown; open24h?:unknown;
  volCcy24h?:unknown; bidPx?:unknown; bidSz?:unknown;
  askPx?:unknown; askSz?:unknown; ts?:unknown;
};
type OkxEnvelope = {code?:unknown; data?:unknown};

const OKX_US_API='https://us.okx.com/api/v5';

/** Read-only OKX US linear USDT swap universe. Missing trade counts remain null. */
export function createOkxPerpetualUniverseScanner(
  fetcher:Fetcher=(url,init)=>fetch(url,init),
  now:()=>number=Date.now
) {
  return async function scan(options:{
    limit?:number; minQuoteVolume24h?:number; minTrades24h?:number;
    maxSpreadBps?:number; maxAbsPriceChangePct24h?:number
  }={}):Promise<PerpetualUniverseCandidate[]> {
    const requestedLimit=options.limit??100;
    if(!Number.isInteger(requestedLimit)||requestedLimit<1||requestedLimit>1000)
      throw new RangeError('OKX合约扫描数量限制无效。');
    const minVolume=options.minQuoteVolume24h??10_000_000;
    const maxSpreadBps=options.maxSpreadBps??30;
    const maxAbsPriceChangePct24h=options.maxAbsPriceChangePct24h??50;
    if(!Number.isFinite(minVolume)||minVolume<0||
       !Number.isFinite(maxSpreadBps)||maxSpreadBps<=0||
       !Number.isFinite(maxAbsPriceChangePct24h)||maxAbsPriceChangePct24h<=0)
      throw new RangeError('合约扫描门槛无效。');

    const request=async(endpoint:string):Promise<unknown>=>{
      const response=await fetcher(OKX_US_API+endpoint,{
        method:'GET',credentials:'omit',redirect:'error',
        signal:AbortSignal.timeout(7000),
        headers:{Accept:'application/json'}
      });
      if(!response.ok)
        throw new Error('OKX 美国站合约扫描请求失败：HTTP '+response.status);
      const payload=await response.json() as OkxEnvelope;
      if(payload?.code!=='0'||!Array.isArray(payload.data))
        throw new Error('OKX 美国站合约扫描返回格式异常。');
      return payload.data;
    };

    const [instrumentPayload,tickerPayload]=await Promise.all([
      request('/public/instruments?instType=SWAP'),
      request('/market/tickers?instType=SWAP')
    ]);
    if(!Array.isArray(instrumentPayload)||!Array.isArray(tickerPayload))
      throw new Error('OKX 美国站合约目录或行情格式异常。');

    const specs=new Map<string,{base:string;ctVal:number;ctMult:number}>();
    for(const value of instrumentPayload as OkxInstrument[]) {
      if(!value||typeof value.instId!=='string') continue;
      const match=/^(.+)-USDT-SWAP$/.exec(value.instId);
      if(!match||value.state!=='live'||value.settleCcy!=='USDT'||value.ctType!=='linear')
        continue;
      const base=match[1];
      const ctVal=number(value.ctVal);
      const ctMult=value.ctMult===undefined||value.ctMult===null||value.ctMult===''?1:number(value.ctMult);
      if(value.ctValCcy!==base||!positive(ctVal)||!positive(ctMult)) continue;
      specs.set(value.instId,{base,ctVal,ctMult});
    }

    const asOf=now();
    const seen=new Set<string>();
    const warnings=['OKX 美国站未提供可靠的24小时成交笔数；该指标不参与筛选和评分。'];
    const rows=(tickerPayload as OkxTicker[]).flatMap(row=>{
      if(!row||typeof row.instId!=='string'||seen.has(row.instId)) return [];
      const spec=specs.get(row.instId);
      if(!spec) return [];

      const last=number(row.last),open=number(row.open24h);
      const baseVolume=number(row.volCcy24h);
      const bid=number(row.bidPx),bidSz=number(row.bidSz);
      const ask=number(row.askPx),askSz=number(row.askSz);
      const timestamp=number(row.ts);

      if(!positive(last)||!positive(open)||!positive(baseVolume)||
         !positive(bid)||!positive(bidSz)||!positive(ask)||!positive(askSz)||
         !Number.isFinite(timestamp)||timestamp>asOf+30_000||asOf-timestamp>120_000||
         ask<bid) return [];

      // OKX volCcy24h is base-currency volume for linear swaps.
      // Convert it to USDT turnover using the latest traded price.
      const quoteVolume24h=baseVolume*last;
      const priceChangePct24h=(last/open-1)*100;

      // bidSz/askSz are contract counts. Convert using contract value,
      // multiplier, and the corresponding quote price.
      const contractBase=spec.ctVal*spec.ctMult;
      const bidNotionalUsdt=bidSz*contractBase*bid;
      const askNotionalUsdt=askSz*contractBase*ask;
      const mid=(bid+ask)/2;
      const spreadBps=(ask-bid)/mid*10_000;

      if(!positive(quoteVolume24h)||!Number.isFinite(priceChangePct24h)||
         !positive(bidNotionalUsdt)||!positive(askNotionalUsdt)||
         !Number.isFinite(spreadBps)||spreadBps>maxSpreadBps||
         quoteVolume24h<minVolume||
         Math.abs(priceChangePct24h)>maxAbsPriceChangePct24h) return [];

      seen.add(row.instId);
      return [{
        symbol:spec.base+'USDT',
        instId:row.instId,
        settleCcy:'USDT',
        contractType:'linear',
        quoteVolume24h,
        priceChangePct24h,
        tradeCount24h:null,
        spreadBps,
        bidNotionalUsdt,
        askNotionalUsdt,
        rank:0,
        asOf:Math.min(timestamp,asOf),
        warnings:[...warnings]
      }];
    }).sort((a,b)=>
      b.quoteVolume24h-a.quoteVolume24h||
      Math.abs(b.priceChangePct24h)-Math.abs(a.priceChangePct24h)||
      a.symbol.localeCompare(b.symbol)
    ).slice(0,requestedLimit);

    return rows.map((row,index)=>({...row,rank:index+1}));
  };
}

export const scanOkxUsdtPerpetuals=
  createCachedPerpetualUniverseScanner(createOkxPerpetualUniverseScanner());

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
