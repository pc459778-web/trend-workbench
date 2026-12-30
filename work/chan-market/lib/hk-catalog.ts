import type {Instrument} from './market-types';

const rows=[
  ['00700','腾讯控股','Tencent','騰訊控股 txkg tengxun'],
  ['09988','阿里巴巴-W','Alibaba','阿里巴巴 alibaba baba'],
  ['01810','小米集团-W','Xiaomi','小米集團 xiaomi'],
  ['03690','美团-W','Meituan','美團 meituan'],
  ['00005','汇丰控股','HSBC','匯豐控股 huifeng'],
  ['00941','中国移动','China Mobile','中國移動 zhongguoyidong'],
  ['00939','建设银行','China Construction Bank','建設銀行 jiansheyinhang ccb'],
  ['01211','比亚迪股份','BYD','比亞迪股份 biyadi'],
  ['00981','中芯国际','SMIC','中芯國際 zhongxinguoji'],
  ['00388','香港交易所','HKEX','香港交易及結算所 港交所 hkex gangjiaosuo'],
  ['02318','中国平安','Ping An','中國平安 pingan'],
  ['01299','友邦保险','AIA','友邦保險 youbang'],
  ['09618','京东集团-SW','JD.com','京東集團 jingdong'],
  ['01024','快手-W','Kuaishou','快手 kuaishou'],
  ['00883','中国海洋石油','CNOOC','中國海洋石油 中海油'],
] as const;

export const HK_INSTRUMENTS:Instrument[]=rows.map(([code,name])=>({
  id:'hk:'+code+'.HK',market:'hk',symbol:code+'.HK',name,exchange:'HKEX',currency:'HKD',
}));

export function hongKongSymbol(input:string):string|null {
  const match=/^(?:HK(\d{1,5})|(\d{1,5})(?:\.HK)?)$/i.exec(input.trim());
  const code=match?.[1]??match?.[2];
  return code&&Number(code)>0?code.padStart(5,'0')+'.HK':null;
}

export function searchHongKong(query:string):Instrument[] {
  const key=query.trim().toLowerCase(), exact=hongKongSymbol(key);
  return HK_INSTRUMENTS.filter((item,i)=>exact ? item.symbol===exact
    : !key||rows[i].join(' ').toLowerCase().includes(key));
}

export function hongKongEnglishName(name:string):string {
  return rows.find(([,zh])=>zh===name)?.[2]??name;
}
