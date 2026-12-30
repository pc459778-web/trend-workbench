import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { DEFAULT_THEME, WORKBENCH_THEME_KEY, findWorkbenchTheme, themeInitScript, workbenchThemes } from '../lib/workbench-themes.ts';

function firstPaint(read: () => string | null) {
  const root = { dataset: { workbenchTheme: '' }, style: { colorScheme: '' } };
  const metadata = new Map<string, string>();
  const document = {
    documentElement: root,
    querySelector: (selector: string) => ({
      setAttribute(name: string, value: string) {
        assert.equal(name, 'content');
        metadata.set(selector, value);
      },
    }),
  };
  const localStorage = { getItem(key: string) {
    assert.equal(key, WORKBENCH_THEME_KEY);
    return read();
  }};
  runInNewContext(themeInitScript, { document, localStorage });
  return {
    id: root.dataset.workbenchTheme,
    scheme: root.style.colorScheme,
    colorScheme: metadata.get('meta[name="color-scheme"]'),
    surface: metadata.get('meta[name="theme-color"]'),
  };
}

test('new, unavailable or unrecognized preferences use Aurora before the first paint', () => {
  assert.equal(DEFAULT_THEME, 'aurora');
  const expected = { id: 'aurora', scheme: 'dark', colorScheme: 'dark', surface: '#0d1626' };
  for (const value of [null, 'missing']) {
    assert.equal(findWorkbenchTheme(value).id, DEFAULT_THEME);
    assert.deepEqual(firstPaint(() => value), expected);
  }
  assert.deepEqual(firstPaint(() => { throw new Error('Storage unavailable'); }), expected);
});

test('saved themes, including Mint White from V2, retain their original appearance', () => {
  assert.equal(WORKBENCH_THEME_KEY, 'workbench-theme-v1');
  assert.equal(findWorkbenchTheme('mint').id, 'mint');
  for (const {id, scheme, surface} of workbenchThemes) {
    assert.deepEqual(firstPaint(() => id), { id, scheme, colorScheme: scheme, surface });
    assert.equal(findWorkbenchTheme(id).id, id);
  }
});
