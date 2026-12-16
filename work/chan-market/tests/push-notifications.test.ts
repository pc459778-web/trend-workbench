import test from 'node:test';
import assert from 'node:assert/strict';
import {sendPhonePush} from '../lib/push-notifications.ts';
const topic='a1b2c3d4e5f60718293a4b5c';
test('phone push posts to the fixed ntfy host using the configured topic',async()=>{
  let captured:{url:string;init:RequestInit}|undefined;
  const result=await sendPhonePush(topic,{title:'BTCUSDT · 1h',message:'收盘确认，多头条件成立。'},{
    fetcher:async(url,init)=>{captured={url,init};return new Response(null,{status:200});}
  });
  assert.deepEqual(result,{ok:true,status:200});
  assert.equal(captured?.url,`https://ntfy.sh/${topic}`);
  assert.equal(captured?.init.method,'POST');
  assert.equal(captured?.init.body,'收盘确认，多头条件成立。');
});
test('invalid or short topics are rejected before network access',async()=>{
  let calls=0;
  await assert.rejects(()=>sendPhonePush('public',{title:'x',message:'y'},{fetcher:async()=>{calls++;return new Response();}}),/configured 16–64 character topic name/);
  assert.equal(calls,0);
});
test('empty notices and provider errors are rejected',async()=>{
  await assert.rejects(()=>sendPhonePush(topic,{title:' ',message:'x'}),/required/);
  await assert.rejects(()=>sendPhonePush(topic,{title:'x',message:'y'},{fetcher:async()=>new Response(null,{status:503})}),/HTTP 503/);
});

test('phone push preserves multi-line alert formatting and applies priority',async()=>{
  let captured:RequestInit|undefined;
  const message=['BTCUSDT · 1h','方向：做多','确认收盘价：100','触发价：101','止损：98'].join('\n');
  await sendPhonePush(topic,{title:'Trend Workbench · BTCUSDT 进场确认',message,priority:'high'},{
    fetcher:async(_url,init)=>{captured=init;return new Response(null,{status:200});}
  });
  assert.equal(captured?.body,message);
  assert.match(String(captured?.body),/BTCUSDT · 1h\n方向：做多\n确认收盘价：100/);
  const headers=new Headers(captured?.headers);
  assert.equal(headers.get('Priority'),'high');
  const titleHeader=headers.get('X-Title')||'';
  const encodedTitle=titleHeader.match(/^=\?UTF-8\?B\?(.+)\?=$/);
  assert.ok(encodedTitle,'non-ASCII title must use RFC 2047');
  const decodedTitle=new TextDecoder().decode(Uint8Array.from(atob(encodedTitle[1]),char=>char.charCodeAt(0)));
  assert.equal(decodedTitle,'Trend Workbench · BTCUSDT 进场确认');
});
test('phone push bounds title and message lengths before sending',async()=>{
  let captured:RequestInit|undefined;
  await sendPhonePush(topic,{title:'T'.repeat(140),message:'M'.repeat(4100)},{
    fetcher:async(_url,init)=>{captured=init;return new Response(null,{status:200});}
  });
  const encodedTitle=new Headers(captured?.headers).get('X-Title')||'';
  const titleMatch=encodedTitle.match(/^=\?UTF-8\?B\?(.+)\?=$/);
  assert.ok(titleMatch,'non-ASCII title must use RFC 2047');
  const title=new TextDecoder().decode(Uint8Array.from(atob(titleMatch[1]),char=>char.charCodeAt(0)));
  assert.equal(title,'T'.repeat(120));
  assert.equal(String(captured?.body).length,4000);
});
