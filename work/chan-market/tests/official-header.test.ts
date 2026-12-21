import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';
import test from 'node:test';
import { build, type Plugin } from 'esbuild';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const project = fileURLToPath(new URL('../', import.meta.url));

// The production page starts in Chinese on the server. Supply the English
// context for the second render, just as the language toggle does in the UI.
const englishContext: Plugin = {
  name: 'english-language-context',
  setup(builder) {
    builder.onResolve({filter: /^@\/lib\/language$/}, () => ({path:'language', namespace:'english'}));
    builder.onLoad({filter: /.*/, namespace:'english'}, () => ({
      contents: `export const LanguageProvider = ({children}) => children;
        export const useLanguage = () => ({language:'en', locale:'en-US', setLanguage() {}, t:(_zh,en) => en});`,
    }));
  },
};

// Check the rendered homepage, so an unused constant or a link in a footer
// cannot satisfy the release check. No network or browser is needed.
async function renderHeader(language: 'zh' | 'en') {
  const bundle = await build({
    absWorkingDir: project, entryPoints: ['app/page.tsx'], bundle: true, write: false,
    platform: 'node', format: 'cjs', packages: 'external', alias: {'@': project},
    jsx: 'automatic', plugins: language === 'en' ? [englishContext] : [],
  });
  const compiled = {exports: {} as {default: ComponentType}};
  compileFunction(bundle.outputFiles[0].text, ['module', 'exports', 'require'])(
    compiled, compiled.exports, createRequire(import.meta.url),
  );
  const html = renderToStaticMarkup(createElement(compiled.exports.default));
  const subtitle = html.match(/class="instrument-identity"[\s\S]*?<p>([\s\S]*?)<\/p>/)?.[1].replace(/<[^>]*>/g, '').trim();
  assert.equal(subtitle, 'Bitcoin', 'The initial BTC subtitle should contain only the asset name.');
  const header = html.match(/<header\b[^>]*>([\s\S]*?)<\/header>/)?.[1];
  assert.ok(header, 'The workbench header is missing.');
  assert.doesNotMatch(header, /\b(?:binance|okx)\b|币安|欧易/i,
    'Exchange names should not appear in the top navigation.');
  assert.doesNotMatch(html, /AI STRUCTURE BIAS|Forward outlook|Similar historical outcomes|后续点位预判|相似样本结果|Entry evidence/i,
    'Retired forecast panels and scorecards must not return to the main workbench.');
  assert.match(html, /data-testid="paper-trading-panel"/, 'The paper-only portfolio panel should be visible on the main workbench.');
  assert.match(html, /仅模拟|Paper only/, 'The simulated account must clearly disclose that it never sends live orders.');
  return Array.from(header.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g), ([, attrs, contents]) => ({
    href: attrs.match(/\shref="([^"]*)"/)?.[1],
    text: contents.replace(/<(\w+)\b[^>]*\saria-hidden="true"[^>]*>[\s\S]*?<\/\1>/g, '')
      .replace(/<[^>]*>/g, '').trim(),
  }));
}

for (const language of ['zh', 'en'] as const) {
  test(`official header keeps the product name and omits developer/community links (${language})`, async () => {
    const anchors = await renderHeader(language);
    // Expected official identities are independent of the application configuration.
    const productName = language === 'zh' ? '趋势判断工作台' : 'Trend Workbench';
    assert.deepEqual(anchors.filter(link => link.href === '/'), [{href: '/', text: productName}],
      'The workbench product link should remain in the header.');
    assert.equal(anchors.some(link => link.href === 'https://x.com/bi_9527zx'), false,
      'The developer link should be absent from the header.');
    assert.equal(anchors.some(link => link.href === 'https://t.me/jujishou9527'), false,
      'The community link should be absent from the header.');
  });
}
