"use client";

import {useEffect, useRef, useState} from 'react';
import type {MarketData} from '@/lib/market-types';
import {advanceQuoteSequence,quotePeriodBounds,selectQuoteOverlay,type QuoteSequence,type SourceQuote} from '@/lib/quote-overlay';
import {displayTransportQuote,quotePollDelay} from '@/lib/quote-transport';
import {subscribeEquityTrades} from '@/lib/equity-quote-stream';

interface Frame {
  key:string; refreshVersion:number; status:string|undefined; checkedAt:number; sequence:QuoteSequence|null;
  trade:SourceQuote|null; streamConnected:boolean;
}

export function useMarketQuote(data:MarketData|null, enabled:boolean, clock:number, reconcile?:()=>void,refreshVersion=0):
  Partial<ReturnType<typeof displayTransportQuote>> {
  const instrument=data?.instrument;
  const key=enabled&&data&&instrument&&!['crypto','perp','hkf'].includes(instrument.market)?new URLSearchParams({
    market:instrument.market,symbol:instrument.symbol,interval:data.interval,source:data.source,adjustment:data.adjustment,
    ...(instrument.contract?{contract:instrument.contract}:{}),
  }).toString():'';
  const latest=useRef({data,reconcile});
  useEffect(()=>{latest.current={data,reconcile};},[data,reconcile]);
  const [frame,setFrame]=useState<Frame|null>(null);
  useEffect(()=>{
    if(!key)return;
    const identity=new URLSearchParams(key);
    const market=identity.get('market'),symbol=identity.get('symbol')!;
    const equity=market==='us'||market==='hk'||market==='cn';
    let timer:number|undefined, request:AbortController|undefined;
    let sequence:QuoteSequence|null=null;
    let trade:SourceQuote|null=null, streamConnected=false, status:string|undefined;
    let stopStream:(()=>void)|undefined, streamGeneration=0;
    let lastReconcile=-Infinity;
    function publish(now:number){
      setFrame({key,refreshVersion,status,checkedAt:now,sequence,trade,streamConnected});
    }
    function disconnect(){
      ++streamGeneration;
      stopStream?.();
      stopStream=undefined;
      streamConnected=false;
    }
    function snapshot(){
      const value=latest.current.data;
      return value&&value.instrument.id===market+':'+symbol&&value.interval===identity.get('interval')&&
        value.source===identity.get('source')&&value.adjustment===identity.get('adjustment')&&
        (value.instrument.contract??null)===identity.get('contract')?value:null;
    }
    function updateStream(now:number){
      if(!equity)return;
      if(!quotePeriodBounds(market,'1m',Math.floor(now/1000))){disconnect();return;}
      if(stopStream)return;
      const generation=++streamGeneration;
      stopStream=subscribeEquityTrades(market,symbol,receipt=>{
        const data=snapshot(), at=Date.now();
        if(generation!==streamGeneration||!data||receipt.time<(trade?.time??-Infinity)||!selectQuoteOverlay(data,receipt,at))return;
        trade=receipt;
        streamConnected=true;
        publish(at);
      },()=>{
        if(generation!==streamGeneration||!streamConnected)return;
        streamConnected=false;
        publish(Date.now());
      });
    }
    function refreshSnapshot(now:number){
      if(now-lastReconcile>=15000){lastReconcile=now;latest.current.reconcile?.();}
    }
    async function poll(){
      if(document.hidden||!navigator.onLine||request)return;
      const current=new AbortController();
      request=current;
      const startedAt=Date.now();
      try{
        updateStream(startedAt);
        const response=await fetch('/api/live-quote?'+key,{cache:'no-store',signal:AbortSignal.any([current.signal,AbortSignal.timeout(18000)])});
        if(!response.ok)throw new Error();
        const value:unknown=await response.json();
        if(!value||typeof value!=='object'||Array.isArray(value))throw new Error();
        const body=value as Record<string,unknown>;
        if(!['market','symbol','interval'].every(k=>body[k]===identity.get(k))||typeof body.status!=='string')throw new Error();
        if(request!==current)return;
        const checkedAt=Date.now(), data=snapshot();
        if(body.status==='quote'&&data){
          const update=advanceQuoteSequence(data,sequence,body.quote,checkedAt);
          sequence=update.sequence;
          if(update.reconcile)refreshSnapshot(checkedAt);
        }
        status=body.status;
        publish(checkedAt);
      }catch{
        if(request===current){status='unavailable';publish(Date.now());}
      }finally{
        if(request===current){
          request=undefined;
          timer=window.setTimeout(poll,quotePollDelay(status??'unavailable',equity,startedAt,Date.now()));
        }
      }
    }
    function cancel(){
      disconnect();
      window.clearTimeout(timer);
      const previous=request;
      request=undefined;
      previous?.abort();
    }
    function onAvailability(){
      cancel();
      sequence=null;
      trade=null;
      status='unavailable';
      publish(Date.now());
      if(!document.hidden&&navigator.onLine)refreshSnapshot(Date.now());
      void poll();
    }
    void poll();
    window.addEventListener('online',onAvailability);
    window.addEventListener('offline',onAvailability);
    document.addEventListener('visibilitychange',onAvailability);
    return ()=>{
      cancel();
      window.removeEventListener('online',onAvailability);
      window.removeEventListener('offline',onAvailability);
      document.removeEventListener('visibilitychange',onAvailability);
    };
  },[key,refreshVersion]);
  const active=key&&frame?.key===key&&frame.refreshVersion===refreshVersion?frame:null;
  return active&&data?displayTransportQuote(data,active.sequence,active.status,active.trade,
    active.streamConnected,Math.max(clock,active.checkedAt)):{};
}
