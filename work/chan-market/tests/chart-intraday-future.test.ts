import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {compileFunction} from 'node:vm';
import {build} from 'esbuild';
import {createElement,type ComponentProps} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type TerminalChart from '../components/terminal-chart';
import type {Candle} from '../lib/market-types';

const root=fileURLToPath(new URL('../',import.meta.url));
const bundle=await build({absWorkingDir:root,entryPoints:['components/terminal-chart.tsx'],platform:'node',format:'cjs',
  packages:'external',alias:{'@':root},bundle:true,write:false,jsx:'automatic'});
const compiled={exports:{} as {default:typeof TerminalChart}};
compileFunction(bundle.outputFiles[0].text,['module','exports','require'])(compiled,compiled.exports,createRequire(import.meta.url));
type Props=ComponentProps<typeof TerminalChart>;
const base:Candle={time:1764063000,open:65,high:68,low:61,close:62,volume:120,closed:true};
const history=Array.from({length:45},(_,i)=>({...base,time:base.time+i*60}));
const tail=history.at(-1)!;
const independent:Candle={time:tail.time+600,open:69,high:74,low:66,close:71,volume:324,closed:false};
const layers={strokes:false,segments:false,centers:false,signals:false,scenarios:false,fractals:false,setups:false};
function render(extra:Partial<Props>={}){
  return renderToStaticMarkup(createElement(compiled.exports.default,{
    drawings:{editing:null,marks:[]} as unknown as Props['drawings'],candles:history,analysis:null,layers,
    market:'commodity',symbol:'CL=F',interval:'1m',...extra,
  }));
}
const badge='data-testid="chart-current-price-badge"';
const lane='data-testid="chart-detached-bar"';
test('separate OHLCV lane retains all historical bars and the latest trade sets its own price marker',()=>{
  const markup=render({detachedBar:independent,quotePrice:72});
  assert.ok(markup.includes(lane+' data-time="'+independent.time+'"'));
  assert.match(markup,/独立盘中K线[^"]*开 69\.00[^"]*高 74\.00[^"]*低 66\.00[^"]*收 71\.00[^"]*成交量 324/);
  assert.equal((markup.match(/class="trading-candle"/g)??[]).length,history.length);
  assert.ok(markup.includes('data-testid="chart-current-price-line" data-price="72"'));
  assert.ok(markup.includes(badge+' data-price="72"'));
  assert.ok(render({detachedBar:independent}).includes(badge+' data-price="71"'));
});
test('only a valid price is drawn when OHLCV is missing, stale, already confirmed or invalid',()=>{
  const invalid=[undefined,{...independent,time:tail.time},{...independent,time:tail.time-60},
    {...independent,time:Infinity},{...independent,closed:true},{...independent,high:60},
    {...independent,volume:-2},{...independent,close:NaN}];
  for(const detachedBar of invalid){
    const markup=render({detachedBar,quotePrice:70});
    assert.ok(!markup.includes(lane));
    assert.ok(markup.includes(badge+' data-price="70"'));
    assert.equal((markup.match(/class="trading-candle"/g)??[]).length,history.length);
  }
  assert.ok(render({quotePrice:NaN}).includes(badge+' data-price="62"'));
});
test('same-period independent OHLC is only shown against an unfinished history tail; a compatible tick takes precedence',()=>{
  const candles=history.with(-1,{...tail,closed:false});
  const detachedBar={...independent,time:tail.time};
  assert.ok(render({candles,detachedBar}).includes(lane));
  const markup=render({candles,liveBar:{...detachedBar,close:73},detachedBar});
  assert.ok(!markup.includes(lane));
  assert.ok(markup.includes(badge+' data-price="73"'));
  assert.equal((markup.match(/class="trading-candle"/g)??[]).length,history.length);
});
