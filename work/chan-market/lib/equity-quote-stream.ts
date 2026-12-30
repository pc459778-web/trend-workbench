import {quotePeriodBounds, type SourceQuote} from './quote-overlay.ts';

type EquityMarket = 'us'|'cn'|'hk';

// Yahoo's PricingData messages carry an exchange timestamp in milliseconds.
// A subscription symbol and a recent regular-session price must both match.
function yahooSymbol(market:EquityMarket, symbol:string) {
  if(market==='cn')return /^\d{6}\.(SH|SZ)$/.test(symbol)?symbol.replace(/\.SH$/,'.SS'):null;
  if(market==='hk')return /^\d{5}\.HK$/.test(symbol)?symbol.slice(0,-3).replace(/^0(?=\d{4}$)/,'')+'.HK':null;
  return /^\^?[A-Z][A-Z0-9.-]{0,15}$/.test(symbol)?symbol.replace('.','-'):null;
}

interface PricingFields {
  id?:string; price?:number; millis?:number; currency?:string; exchange?:string; type?:number; hours?:number;
}

function pricingFields(encoded:string):PricingFields {
  const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
  const view=new DataView(bytes.buffer), decoder=new TextDecoder();
  let offset=0;
  function varint() {
    let value=0;
    for(let shift=0;shift<70&&offset<bytes.length;shift+=7){
      const byte=bytes[offset++];
      value+=(byte&127)*2**shift;
      if(byte<128)return value;
    }
    throw Error('Incomplete quote field');
  }
  const fields:PricingFields={};
  while(offset<bytes.length){
    const tag=varint(), field=Math.floor(tag/8);
    switch(tag%8){
      case 0: {
        const value=varint();
        if(field===3&&Number.isSafeInteger(value)&&value%2===0)fields.millis=value/2;
        if(field===6)fields.type=value;
        if(field===7)fields.hours=value;
        break;
      }
      case 2: {
        const size=varint(),end=offset+size;
        if(end>bytes.length)throw Error('Incomplete quote string');
        if(field===1||field===4||field===5){
          const name=field===1?'id':field===4?'currency':'exchange';
          fields[name]=decoder.decode(bytes.subarray(offset,end));
        }
        offset=end;
        break;
      }
      case 5:
        if(field===2)fields.price=view.getFloat32(offset,true);
        offset+=4;
        break;
      case 1: offset+=8; break;
      default: throw Error('Unknown quote wire type');
    }
    if(offset>bytes.length)throw Error('Incomplete quote');
  }
  return fields;
}

const usVenues=new Set(['NMS','NGM','NCM','NYQ','PCX','ASE','BTS','BATS','PNK','SNP','DJI','NIM','NYS','CGI','WCB']);

export function readEquityPush(market:EquityMarket,symbol:string,raw:unknown,nowMs:number):SourceQuote|null {
  if(typeof raw!=='string'||raw.length>8192)return null;
  try{
    const frame=JSON.parse(raw);
    if(frame?.type!=='pricing'||typeof frame.message!=='string')return null;
    const tick=pricingFields(frame.message);
    const currency=market==='us'?'USD':market==='hk'?'HKD':'CNY';
    const expected=yahooSymbol(market,symbol);
    if(!expected||tick.id!==expected||!tick.exchange||tick.hours!==1||![8,9,20].includes(tick.type??0)
      ||(tick.currency&&tick.currency!==currency)||!tick.price||!Number.isFinite(tick.price)||tick.price<=0||!tick.millis
      ||!Number.isFinite(nowMs)||tick.millis>nowMs+2000||nowMs-tick.millis>60000)return null;
    const time=Math.floor(tick.millis/1000);
    if(!quotePeriodBounds(market,'1d',time)||!quotePeriodBounds(market,'1d',Math.floor(nowMs/1000)))return null;
    let venue:string;
    if(market==='us'){
      if(!usVenues.has(tick.exchange))return null;
      venue='Yahoo Finance';
    }else if(market==='hk'){
      // Non-HKD counters need an explicit currency from the vendor.
      if(tick.exchange!=='HKG'||(!tick.currency&&/^(8|09)/.test(symbol)))return null;
      venue='XHKG';
    }else{
      const shanghai=symbol.endsWith('.SH');
      if(tick.exchange!==(shanghai?'SHH':'SHZ')||(!tick.currency&&/^(900|200)/.test(symbol)))return null;
      venue=shanghai?'XSHG':'XSHE';
    }
    return {market,symbol,currency,time,venue,provider:'yahoo',quality:'observed',price:Number(tick.price.toPrecision(7))};
  }catch{return null;}
}

/** Owns one visible symbol. HTTP snapshots can keep updating independently. */
export function subscribeEquityTrades(market:EquityMarket,symbol:string,onTrade:(quote:SourceQuote)=>void,onDisconnect?:()=>void) {
  const id=yahooSymbol(market,symbol);
  if(!id||typeof WebSocket==='undefined')return ()=>{};
  let disposed=false, socket:WebSocket|undefined, retry:number|undefined, watchdog:number|undefined;
  let backoff=1500;
  function retryLater(){
    if(disposed)return;
    onDisconnect?.();
    retry=window.setTimeout(connect,backoff);
    backoff=Math.min(60000,backoff*2);
  }
  function connect(){
    if(disposed)return;
    let active:WebSocket;
    try{active=new WebSocket('wss://streamer.finance.yahoo.com/?version=2');}
    catch{retryLater();return;}
    socket=active;
    const armTimeout=(ms:number)=>{
      window.clearTimeout(watchdog);
      watchdog=window.setTimeout(()=>active.close(),ms);
    };
    armTimeout(10000);
    active.onopen=()=>{
      active.send(JSON.stringify({subscribe:[id]}));
      armTimeout(60000);
    };
    active.onmessage=event=>{
      if(disposed||active!==socket)return;
      const quote=readEquityPush(market,symbol,event.data,Date.now());
      if(quote){backoff=1500;armTimeout(60000);onTrade(quote);}
    };
    active.onerror=()=>active.close();
    active.onclose=()=>{
      if(disposed||active!==socket)return;
      socket=undefined;window.clearTimeout(watchdog);retryLater();
    };
  }
  connect();
  return ()=>{
    disposed=true;window.clearTimeout(retry);window.clearTimeout(watchdog);
    if(socket){socket.onopen=null;socket.onmessage=null;socket.onclose=null;socket.onerror=null;socket.close();}
  };
}
