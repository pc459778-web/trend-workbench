import assert from 'node:assert/strict';
import test from 'node:test';
import {equityPerpRegion,searchEquityPerpetuals,searchPerpetuals,verifiedBybitEquityListing} from '../lib/perp-catalog.ts';

test('Anthropic and its contract code find the same US equity perpetual',()=>{
  for(const search of [searchPerpetuals,searchEquityPerpetuals]){
    const [bySymbol]=search('ANTUSDT');
    const [byName]=search('anthropic');
    assert.equal(byName?.symbol,'ANTUSDT-PERP');
    assert.equal(byName.id,bySymbol.id);
    assert.match(byName.name,/Anthropic/);
    assert.equal(equityPerpRegion(byName.symbol),'EQUITY');
    assert.ok(!search('Aragon').some(row=>row.id===byName.id));
  }
});

test('Bybit stock identity is explicit and limited to the verified ANT contract',()=>{
  for(const pair of ['ANTUSDT','ANTUSDT-PERP']){
    assert.deepEqual(verifiedBybitEquityListing(pair),{
      symbolType:'stock',fullName:'Anthropic',marketRegion:'US',underlyingTicker:'ANT',
    });
  }
  for(const pair of ['ANT','ANTUSDC','PORTALUSDT','BTCUSDT','AAPLUSDT']){
    assert.equal(verifiedBybitEquityListing(pair),undefined);
  }
});
