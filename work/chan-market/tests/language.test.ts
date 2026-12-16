import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../lib/language.tsx',import.meta.url),'utf8');

test('workbench language is permanently initialized in Simplified Chinese',()=>{
  assert.match(source,/useState<Language>\('zh'\)/);
  assert.match(source,/locale:language==='zh'\?'zh-CN':'en-US'/);
  assert.match(source,/document\.documentElement\.lang=language==='zh'\?'zh-CN':'en'/);
});

test('legacy English browser preferences cannot override Chinese',()=>{
  assert.doesNotMatch(source,/localStorage\.getItem\(['"]chan-language-v1['"]\)/);
  assert.match(source,/setLanguage=useCallback\(\(_next:Language\)=>\{\},\[\]\)/);
});
