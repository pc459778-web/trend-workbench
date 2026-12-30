import type {Instrument, Interval} from './market-types';
import {equityPerpBases} from './equity-perp-listings.ts';

export const perpVenues={bybit:'Bybit',binance:'USDⓈ-M'} as const;
export type PerpVenue=keyof typeof perpVenues;
type EquityRegion=keyof typeof equityPerpBases;
const regionLabels:Record<EquityRegion,[string,string]>={
  EQUITY:['美股','US equity'],KR_EQUITY:['韩股','Korean equity'],
  HK_EQUITY:['港股','Hong Kong equity'],CN_EQUITY:['中国股票','China equity'],
};
const companyNames:Record<string,[string,string]>={
  SKHYNIX:['SK 海力士','SK hynix'],SKHY:['SK 海力士 ADR','SK hynix ADR'],
  SAMSUNG:['三星电子','Samsung Electronics'],HYUNDAI:['现代汽车','Hyundai Motor'],
  SAMSUNGEM:['三星电机','Samsung Electro-Mechanics'],LGELECTRONICS:['LG 电子','LG Electronics'],
  TSLA:['特斯拉','Tesla'],AAPL:['苹果','Apple'],NVDA:['英伟达','NVIDIA'],
  ANT:['Anthropic','Anthropic'],
  AMZN:['亚马逊','Amazon'],GOOGL:['谷歌','Alphabet Google'],MSFT:['微软','Microsoft'],
  META:['Meta 平台','Meta Platforms'],MSTR:['微策略','Strategy MicroStrategy'],
  INTC:['英特尔','Intel'],COIN:['Coinbase','Coinbase'],HOOD:['Robinhood','Robinhood'],
  PLTR:['帕兰蒂尔','Palantir'],TSM:['台积电','Taiwan Semiconductor TSMC'],
  MU:['美光','Micron Technology'],AVGO:['博通','Broadcom'],AMD:['超威半导体','Advanced Micro Devices'],
  QCOM:['高通','Qualcomm'],ORCL:['甲骨文','Oracle'],SPY:['标普500 ETF','SPDR S&P 500 ETF'],
  QQQ:['纳斯达克100 ETF','Invesco QQQ Nasdaq 100 ETF'],CRCL:['Circle','Circle'],
  SNDK:['闪迪','Sandisk'],WDC:['西部数据','Western Digital'],ARM:['安谋','Arm Holdings'],
  BABA:['阿里巴巴 ADR','Alibaba ADR'],PDD:['拼多多','PDD Holdings'],NFLX:['奈飞','Netflix'],
  DIS:['迪士尼','Walt Disney'],UBER:['优步','Uber'],WMT:['沃尔玛','Walmart'],
  JPM:['摩根大通','JPMorgan Chase'],BRKB:['伯克希尔 B 类股','Berkshire Hathaway BRK.B'],
  CSCO:['思科','Cisco Systems'],COST:['好市多','Costco'],IBM:['IBM','IBM'],
  ADBE:['奥多比','Adobe'],ASML:['阿斯麦','ASML'],XOM:['埃克森美孚','Exxon Mobil'],
  KO:['可口可乐','Coca-Cola'],MCD:['麦当劳','McDonalds'],NKE:['耐克','Nike'],
  PFE:['辉瑞','Pfizer'],DELL:['戴尔','Dell Technologies'],PYPL:['贝宝','PayPal'],
  BYD:['比亚迪','BYD'],MEITUAN:['美团','Meituan'],POPMART:['泡泡玛特','Pop Mart'],
  HK0700:['腾讯控股','Tencent Holdings'],TENCENT:['腾讯','Tencent'],HK1810:['小米集团','Xiaomi'],
  XIAOMI:['小米','Xiaomi'],KUAISHOU:['快手','Kuaishou'],UNITREE:['宇树科技','Unitree Robotics'],
};
interface Contract {base:string;name:string;english:string;region?:EquityRegion}
const contracts:Contract[]=[
  {base:'BTC',name:'比特币永续合约',english:'Bitcoin perpetual'},
  {base:'ETH',name:'以太坊永续合约',english:'Ethereum perpetual'},
];
for(const region of Object.keys(equityPerpBases) as EquityRegion[]){
  for(const base of equityPerpBases[region].split(/\s+/)){
    const [zh,en]=companyNames[base]??[base,base];
    const [marketZh,marketEn]=regionLabels[region];
    contracts.push({base,name:`${zh} · ${marketZh}永续`,english:`${en} · ${marketEn} perpetual`,region});
  }
}

export const PERP_INSTRUMENTS:Instrument[]=contracts.map(({base,name,region})=>{
  const symbol=base+'USDT-PERP';
  return {id:'perp:'+symbol,market:'perp',symbol,name,exchange:region?perpVenues.binance:'',currency:'USDT'};
});
const byBase=new Map(contracts.map(contract=>[contract.base,contract]));
const englishByName=new Map(contracts.map(contract=>[contract.name,contract.english]));
export const perpEnglishName=(name:string)=>englishByName.get(name);
export const equityPerpRegion=(pair:string)=>byBase.get(pair.replace(/USDT(?:-PERP)?$/,''))?.region;

// A matching ticker alone cannot distinguish a stock perpetual from a crypto perpetual.
// Check these fields against the live Bybit listing before using its trade data.
const bybitAnthropic = {symbolType:'stock',fullName:'Anthropic',marketRegion:'US',underlyingTicker:'ANT'} as const;
export function verifiedBybitEquityListing(pair:string) {
  if(pair==='ANTUSDT'||pair==='ANTUSDT-PERP')return bybitAnthropic;
  return undefined;
}

export function normalizePerpSymbol(input:string):string|null {
  const key=input.trim().toUpperCase().replace(/[\s/._-]/g,'').replace(/:USDT$/,'');
  const match=byBase.get(key)||byBase.get(key.replace(/(?:USDT)?PERP$|USDT$/,''));
  return match?match.base+'USDT-PERP':null;
}

function matchesPerps(query:string,equitiesOnly:boolean):Instrument[] {
  const key=query.trim().toLowerCase(),exact=normalizePerpSymbol(key),matches:Instrument[]=[];
  for(const [index,item] of PERP_INSTRUMENTS.entries()){
    const contract=contracts[index];
    if(equitiesOnly&&!contract.region)continue;
    if(exact===item.symbol)matches.unshift(item);
    else if((item.symbol+' '+item.name+' '+contract.english).toLowerCase().includes(key))matches.push(item);
  }
  return matches;
}
export const searchPerpetuals=(query:string)=>matchesPerps(query,false);
export const searchEquityPerpetuals=(query:string)=>matchesPerps(query,true);

export const bybitIntervals:Record<Interval,string>={
  '1m':'1','5m':'5','15m':'15','30m':'30','1h':'60','4h':'240','1d':'D','1w':'W','1M':'M',
};
export const perpSource=(venue:PerpVenue,pair:string)=>perpVenues[venue]+' 永续成交行情 · '+pair;
