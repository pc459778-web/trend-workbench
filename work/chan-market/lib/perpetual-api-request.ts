export type PerpetualVenue='Binance'|'OKX';
export type LongShortSeries='global-accounts'|'top-accounts'|'top-positions';
export type PerpetualApiRequest =
 | {kind:'open-interest';venue:PerpetualVenue;instrumentId:string;limit:number;period:string}
 | {kind:'funding-history';venue:PerpetualVenue;instrumentId:string;limit:number}
 | {kind:'long-short-ratio';venue:PerpetualVenue;instrumentId:string;limit:number;period:string;series:LongShortSeries};
export type PerpetualApiParseResult={request:PerpetualApiRequest;error:null}|{request:null;error:{status:number;message:string}};
export function parsePerpetualApiRequest(pathname:string,params:URLSearchParams):PerpetualApiParseResult{
 const fail=(message:string,status=400):PerpetualApiParseResult=>({request:null,error:{status,message}});
 const kind=pathname==='/api/perpetual/open-interest'?'open-interest':pathname==='/api/perpetual/funding-history'?'funding-history':pathname==='/api/perpetual/long-short-ratio'?'long-short-ratio':null;
 if(!kind)return fail('未知永续行情接口。',404);
 const venue=params.get('venue'),instrumentId=params.get('instrumentId')||'';
 if(venue!=='Binance'&&venue!=='OKX')return fail('永续行情交易所参数无效。');
 const validInstrument=venue==='Binance'?/^[A-Z0-9_]{3,30}$/.test(instrumentId):/^[A-Z0-9-]{3,40}-SWAP$/.test(instrumentId);
 if(!validInstrument)return fail('永续合约代码格式无效。');
 const limitValue=params.get('limit'),limit=limitValue===null?100:Number(limitValue);
 if(kind==='long-short-ratio'){
  const series=(params.get('series')||'global-accounts') as LongShortSeries;
  if(!['global-accounts','top-accounts','top-positions'].includes(series))return fail('多空比例类型无效。');
  if(venue==='Binance'&&series!=='global-accounts')return fail('Binance 大户比例接口需要 API Key，本工作台只接入免密公开数据。',403);
  if(!Number.isSafeInteger(limit)||limit<2||limit>(venue==='Binance'?500:100))return fail('多空比例请求数量超出允许范围。');
  const period=params.get('period')||'5m';
  const periods=venue==='Binance'?['5m','15m','30m','1h','2h','4h','6h','12h','1d']:['5m','15m','30m','1H','2H','4H','6H','12H','1D'];
  if(!periods.includes(period))return fail('不支持的多空比例周期。');
  return {request:{kind,venue,instrumentId,limit,period,series},error:null};
 }
 const maximum=kind==='open-interest'?(venue==='Binance'?500:100):(venue==='Binance'?1000:400);
 const minimum=kind==='open-interest'?2:1;
 if(!Number.isSafeInteger(limit)||limit<minimum||limit>maximum)return fail('永续行情请求数量超出允许范围。');
 if(kind==='funding-history')return {request:{kind,venue,instrumentId,limit},error:null};
 const period=params.get('period')||'5m';
 const periods=venue==='Binance'?['5m','15m','30m','1h','2h','4h']:['5m','15m','30m','1H','2H','4H'];
 if(!periods.includes(period))return fail('不支持的 OI 周期。');
 return {request:{kind,venue,instrumentId,limit,period},error:null};
}
