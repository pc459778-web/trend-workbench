import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as httpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAveSettings } from '../src/ave-settings.mjs';
import { AveClient } from '../src/ave.mjs';
import { config } from '../src/config.mjs';
import { createServer } from '../src/server.mjs';
import { RadarState } from '../src/state.mjs';

function temporaryData(t) {
  const root = mkdtempSync(join(tmpdir(), 'workbench-radar-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  return server.address().port;
}

test('clean desktop starts without a key and isolates data and parent messages', { timeout: 20000 }, async t => {
  const data = temporaryData(t);
  const root = process.platform === 'darwin' ? join(data, 'Library', 'Application Support') : data;
  const old = join(root, 'TrendWorkbench', 'meme-radar');
  mkdirSync(old, { recursive: true });
  const sentinel = join(old, 'ave-credentials.json');
  writeFileSync(sentinel, 'unreadable test fixture');
  const parent = httpServer((req, res) => {
    res.end(JSON.stringify({ app: 'trend-workbench', pid: process.pid, activeWindows: 1 }));
  });
  const parentOrigin = 'http://127.0.0.1:' + await listen(t, parent);
  const child = fork(new URL('../src/main.mjs', import.meta.url), [], {
    windowsHide: true, execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { HOME: data, USERPROFILE: data, LOCALAPPDATA: data, SystemRoot: process.env.SystemRoot,
      TREND_RADAR_PARENT_ORIGIN: parentOrigin, AVE_API_KEY: randomUUID() }
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const exit = once(child, 'exit');
  const [ready] = await Promise.race([once(child, 'message'), exit.then(() => { throw new Error('Radar failed to start'); })]);
  assert.deepEqual(Object.keys(ready), ['port']);
  assert.ok(Number.isInteger(ready.port) && ready.port > 0 && ready.port !== parent.address().port);
  const origin = 'http://127.0.0.1:' + ready.port;
  const page = await fetch(origin);
  assert.equal(page.status, 200);
  assert.ok(page.headers.get('content-security-policy').includes('frame-ancestors ' + parentOrigin + ';'));
  assert.ok((await page.text()).includes('name="workbench-origin" content="' + parentOrigin + '"'));
  const { ave } = await (await fetch(origin + '/api/ave-status')).json();
  assert.equal(ave.configured, false);
  assert.equal(ave.hasStoredKey, false);
  const status = await (await fetch(origin + '/api/status')).json();
  assert.equal(status.aveConnection.configured, false);
  assert.equal(status.policy.execution, 'disabled');
  assert.equal(readFileSync(sentinel, 'utf8'), 'unreadable test fixture');
  assert.equal((await fetch(origin + '/ave-credentials.json')).status, 404);
  assert.equal((await fetch(origin + '/src/main.mjs')).status, 404);
  child.disconnect();
  assert.equal((await exit)[0], 0);
});

test('configuration, status, export and error responses never echo keys', async t => {
  const directory = temporaryData(t);
  const candidate = randomUUID();
  let now = Date.now();
  const ave = createAveSettings({
    directory, now: () => now,
    verifyData: async key => {
      if (key !== candidate) throw new Error('upstream echoed ' + key);
      return { key, estimatedCu: 5 };
    }
  });
  const settings = { ...config, stateDir: directory };
  const server = createServer({ settings, ave, state: new RadarState(directory) });
  settings.port = await listen(t, server);
  const origin = 'http://127.0.0.1:' + settings.port;
  const configure = (key, from = origin) => fetch(origin + '/api/ave-configure', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: from },
    body: JSON.stringify({ key })
  });
  assert.equal((await configure(candidate, 'https://example.invalid')).status, 403);
  assert.equal(ave.getKey(), '');
  const saved = await configure(candidate);
  assert.equal(saved.status, 200);
  assert.equal((await saved.text()).includes(candidate), false);
  assert.equal(createAveSettings({ directory }).getKey(), candidate);
  for (const endpoint of ['/api/status', '/api/export', '/api/ave-status', '/health']) {
    const res = await fetch(origin + endpoint);
    assert.equal(res.status, 200, endpoint);
    assert.equal((await res.text()).includes(candidate), false, endpoint);
  }
  now += 2500;
  const rejected = randomUUID();
  const failure = await configure(rejected);
  assert.equal(failure.ok, false);
  const body = await failure.text();
  assert.equal(body.includes(rejected) || body.includes(candidate), false);
  assert.equal(ave.getKey(), candidate);
  ave.remove({});
  assert.equal(createAveSettings({ directory }).getKey(), '');
});

test('AVE checks use only a request header, block redirects and discard provider error details', async t => {
  const directory = temporaryData(t);
  const candidate = randomUUID();
  let calls = 0;
  const market = new AveClient({
    directory,
    fetchImpl: async (url, options) => {
      calls++;
      assert.equal(new URL(url).origin, 'https://prod.ave-api.com');
      assert.equal(url.includes(candidate), false);
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'error');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.headers['X-API-KEY'], candidate);
      return new Response(candidate, { status: 401 });
    }
  });
  const ave = createAveSettings({ directory, verifyData: (key, options) => market.verifyApiKey(key, options) });
  await assert.rejects(ave.configure({ key: candidate }), error =>
    error.code === 'AVE_AUTH' && !error.message.includes(candidate));
  assert.equal(calls, 1);
  assert.equal(ave.getKey(), '');
  assert.equal(JSON.stringify(market.snapshot()).includes(candidate), false);
});
