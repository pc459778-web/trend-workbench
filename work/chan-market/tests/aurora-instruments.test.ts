import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {compileFunction} from 'node:vm';
import test from 'node:test';
import {build} from 'esbuild';
import {createElement, type ComponentType} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

const root=fileURLToPath(new URL('../',import.meta.url));
const bundle=await build({absWorkingDir:root,entryPoints:['components/aurora-instruments.tsx'],
  platform:'node',format:'cjs',packages:'external',alias:{'@':root},bundle:true,write:false,jsx:'automatic'});
type Bar={high:number;low:number;close:number;volume:number};
type Props={bars:Bar[];streaming:boolean;interval:string;format:(n:number)=>string};
const compiled={exports:{} as {QuoteRibbon:ComponentType<Props>}};
compileFunction(bundle.outputFiles[0].text,['module','exports','require'])(compiled,compiled.exports,createRequire(import.meta.url));
const draw=(bars:Bar[],streaming=false)=>renderToStaticMarkup(createElement(compiled.exports.QuoteRibbon,{
  bars,streaming,interval:'15m',format:n=>n.toFixed(2),
}));
const bars=Array.from({length:24},(_,i)=>({low:100+i,high:102+i,close:101+i,volume:10+i}));

test('the compact chart uses the selected period and most recent 24 bars only',()=>{
  const html=draw([{high:999,low:5,close:333,volume:1000},...bars],true);
  assert.match(html,/近 24 根 K 线/);
  assert.match(html,/>15m</);
  assert.match(html,/>125\.00</);
  assert.match(html,/>100\.00</);
  assert.doesNotMatch(html,/>999\.00<|>5\.00</);
  assert.match(html,/aurora-tracer/);
  assert.match(html,/aurora-echo/);
});

test('a short historical prefix omits live signals and future prices',()=>{
  const html=draw(bars.slice(0,3));
  assert.match(html,/近 3 根 K 线/);
  assert.match(html,/>104\.00</);
  assert.doesNotMatch(html,/aurora-echo|aurora-tracer|>125\.00</);
});

test('flat or incomplete series are safe to render',()=>{
  const flat={high:2,low:2,close:2,volume:0};
  assert.doesNotMatch(draw([flat,flat]),/NaN|Infinity/);
  assert.equal(draw([flat]),'');
  assert.equal(draw([flat,{...flat,low:NaN}]),'');
});
