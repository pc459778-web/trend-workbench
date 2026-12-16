"use client";
import { useMemo } from 'react';
import type { Candle, Interval } from '@/lib/market-types';
import { evaluateMarketEnergy } from '@/lib/market-energy';
import { useLanguage } from '@/lib/language';

const SECONDS:Record<Interval,number>={'1m':60,'5m':300,'15m':900,'30m':1800,'1h':3600,'4h':14400,'1d':86400,'1w':604800,'1M':2592000};
const STATE_ZH:Record<string,string>={supportive:'能量支持',opposing:'反向压力',weak:'能量不足',exhaustion:'能量衰竭',unavailable:'数据不可用'};
const STATE_EN:Record<string,string>={supportive:'Supportive',opposing:'Opposing',weak:'Weak',exhaustion:'Exhaustion',unavailable:'Unavailable'};
const PATTERN_ZH:Record<string,string>={volume_breakout:'放量突破',low_volume_pullback:'缩量回踩',high_volume_rejection:'放量受阻',exhaustion:'放量滞涨 / 滞跌',none:'无明确形态',unavailable:'不可判断'};
const PATTERN_EN:Record<string,string>={volume_breakout:'Volume breakout',low_volume_pullback:'Low-volume pullback',high_volume_rejection:'High-volume rejection',exhaustion:'High-volume stall',none:'No clear pattern',unavailable:'Unavailable'};

export default function MarketEnergyPanel({candles,asOf,interval,disabled=false}:{candles:Candle[];asOf:number;interval:Interval;disabled?:boolean}){
 const {language,t}=useLanguage();
 const result=useMemo(()=>disabled?null:evaluateMarketEnergy({candles,asOf,intervalSeconds:SECONDS[interval]}),[candles,asOf,interval,disabled]);
 const state=result?.state??'unavailable',pattern=result?.pattern??'unavailable';
 const pct=(v:number|null)=>v===null?'—':`${(v*100).toFixed(0)}%`;
 const ratio=(v:number|null)=>v===null?'—':`${v.toFixed(2)}x`;
 return <section className="panel energy-panel" aria-label={t('行情能量','Market energy')}>
  <div className="card-top"><span>{t('行情能量','Market energy')} <small>{interval}</small></span><b className={state==='supportive'?'positive':state==='opposing'||state==='exhaustion'?'negative':''}>{language==='zh'?STATE_ZH[state]:STATE_EN[state]}</b></div>
  <div className="energy-pattern"><span>{t('能量形态','Energy pattern')}</span><strong>{language==='zh'?PATTERN_ZH[pattern]:PATTERN_EN[pattern]}</strong></div>
  <div className="energy-metrics">
   <div><span>{t('买卖压力','Pressure')}</span><b>{result?.pressure===null||!result?'—':pct(result.pressure)}</b></div>
   <div><span>{t('近3根量比','Recent volume')}</span><b>{ratio(result?.volumeRatio??null)}</b></div>
   <div><span>{t('单根量比','Latest bar')}</span><b>{ratio(result?.lastBarVolumeRatio??null)}</b></div>
   <div><span>{t('推进效率','Efficiency')}</span><b>{pct(result?.efficiency??null)}</b></div>
  </div>
  <p className="energy-reason">{result?(language==='zh'?(result.pattern!=='none'?result.patternReason:result.reason):result.reason):t('等待已收盘行情数据','Waiting for closed candle data')}</p>
  <p className="micro-copy">{t('OHLCV 能量代理，不等同逐笔主动买卖量差；不构成交易指令。','OHLCV proxy, not true trade-level order-flow delta; not a trade instruction.')}</p>
 </section>;
}
