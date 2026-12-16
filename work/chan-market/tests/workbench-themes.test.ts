import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_THEME,WORKBENCH_THEME_KEY,findWorkbenchTheme,workbenchThemes} from '../lib/workbench-themes.ts';

test('Nebula Neon is the default futuristic dark theme',()=>{
  assert.equal(DEFAULT_THEME,'nebula');
  assert.equal(WORKBENCH_THEME_KEY,'workbench-theme-v2');
  const theme=findWorkbenchTheme(DEFAULT_THEME);
  assert.equal(theme.scheme,'dark');
  assert.equal(theme.surface,'#080d19');
  assert.equal(theme.chart,'#0b1222');
  assert.equal(theme.accent,'#8b7cff');
  assert.equal(theme.up,'#36e0c1');
  assert.equal(theme.down,'#ff718f');
});

test('existing workbench themes remain selectable after adding Nebula',()=>{
  for(const id of ['mint','tradingview','parchment','glacier','amethyst']){
    assert.equal(findWorkbenchTheme(id).id,id);
  }
  assert.equal(workbenchThemes.length,6);
  assert.equal(findWorkbenchTheme('unknown').id,'nebula');
});
