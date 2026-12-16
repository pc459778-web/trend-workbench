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
