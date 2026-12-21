import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readdir, rm } from 'node:fs/promises';
import { createShortTermSignalLedger } from './short-term-signal-ledger.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverFile = fileURLToPath(new URL('./server.mjs', import.meta.url));

async function startServer(cacheDir) {
  const child = spawn(process.execPath, [
    serverFile,
    '--port', '0',
    '--announce-ready',
  ], {
    env: {
      ...process.env,
      TREND_WORKBENCH_TEST_MODE: '1',
      XDG_CACHE_HOME: cacheDir,
      XDG_STATE_HOME: cacheDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');

  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { errors += chunk; });

  const origin = await new Promise((resolve, reject) => {
    let settled = false;

    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      error ? reject(error) : resolve(value);
    };

    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish(new Error(`服务启动超时。\nstdout:\n${output}\nstderr:\n${errors}`));
    }, 12000);

    child.stdout.on('data', () => {
      const match = output.match(/TREND_WORKBENCH_READY (\d+)/);
      if (match) finish(null, `http://127.0.0.1:${match[1]}`);
    });

    child.once('error', error => finish(error));
    child.once('exit', (code, signal) => {
      finish(new Error(
        `服务提前退出：code=${code}, signal=${signal}\nstdout:\n${output}\nstderr:\n${errors}`
      ));
    });
  });

  return { child, origin };
}

async function stopServer(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;

  const exited = once(child, 'exit');
  child.kill('SIGTERM');

  await Promise.race([
    exited,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('等待测试服务退出超时。')), 6000)
    ),
  ]);
}

test('HTTP rejection audit survives retries and server restarts', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'signal-http-integration-'));
  await mkdir(join(cacheDir, 'TrendWorkbench'), { recursive: true });

  let running;

  const candidate = {
    id: 'HTTP-TEST-BTCUSDT-5M-1000-LONG',
    symbol: 'BTCUSDT',
    interval: '5m',
    side: 'long',
    family: 'momentum-burst',
    score: 82,
    coveragePct: 95,
    triggerPrice: 100,
    invalidationPrice: 95,
    targetPrice: 110,
    riskReward: 2,
    asOf: 1000,
    reasons: ['HTTP integration test'],
    warnings: [],
  };

  const postRejection = (origin, body = {
    signal: candidate,
    httpStatus: 422,
    reason: '实际盈亏比不足 2R。',
  }, headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  }) => fetch(`${origin}/api/short-term-signal-rejections`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  try {
    // 第一次启动：验证真实 HTTP 写入。
    running = await startServer(cacheDir);

    const firstResponse = await postRejection(running.origin);
    assert.equal(firstResponse.status, 201);

    const firstBody = await firstResponse.json();
    assert.equal(firstBody.saved, true);
    assert.equal(firstBody.rejection.signal_id, candidate.id);
    assert.equal(firstBody.stats.total, 1);

    // 同一信号重复提交：必须复用同一审计记录。
    const duplicateResponse = await postRejection(running.origin);
    assert.equal(duplicateResponse.status, 201);

    const duplicateBody = await duplicateResponse.json();
    assert.equal(
      duplicateBody.rejection.rejection_id,
      firstBody.rejection.rejection_id
    );
    assert.equal(duplicateBody.stats.total, 1);

    // GET 查询：审计数据存在，普通信号统计不被污染。
    const listResponse = await fetch(
      `${running.origin}/api/short-term-signal-rejections?limit=100`
    );
    assert.equal(listResponse.status, 200);

    const listBody = await listResponse.json();
    assert.equal(listBody.rejections.length, 1);
    assert.equal(listBody.rejections[0].signal_id, candidate.id);
    assert.equal(listBody.rejections[0].reason, '实际盈亏比不足 2R。');
    assert.equal(listBody.stats.total, 1);

    const signalStatsResponse = await fetch(
      `${running.origin}/api/short-term-signals`
    );
    assert.equal(signalStatsResponse.status, 200);

    const signalStatsBody = await signalStatsResponse.json();
    assert.equal(signalStatsBody.stats.published, 0);

    // 非法请求必须被拒绝。
    const wrongContentType = await postRejection(
      running.origin,
      { signal: candidate, httpStatus: 422, reason: 'test' },
      { 'Content-Type': 'text/plain' }
    );
    assert.equal(wrongContentType.status, 415);

    const invalidStatus = await postRejection(running.origin, {
      signal: candidate,
      httpStatus: 399,
      reason: 'test',
    });
    assert.equal(invalidStatus.status, 400);

    const invalidLimit = await fetch(
      `${running.origin}/api/short-term-signal-rejections?limit=1001`
    );
    assert.equal(invalidLimit.status, 400);

    // 停止并重新启动服务：继续使用同一个临时数据库目录。
    await stopServer(running.child);
    running = null;

    running = await startServer(cacheDir);

    // 模拟客户端没有收到上次成功响应后的重试。
    const retryAfterRestart = await postRejection(running.origin);
    assert.equal(retryAfterRestart.status, 201);

    const retryBody = await retryAfterRestart.json();
    assert.equal(
      retryBody.rejection.rejection_id,
      firstBody.rejection.rejection_id
    );
    assert.equal(retryBody.stats.total, 1);

    const afterRestart = await fetch(
      `${running.origin}/api/short-term-signal-rejections`
    );
    assert.equal(afterRestart.status, 200);

    const afterRestartBody = await afterRestart.json();
    assert.equal(afterRestartBody.rejections.length, 1);
    assert.equal(afterRestartBody.stats.total, 1);

  } finally {
    if (running) await stopServer(running.child);
    await rm(cacheDir, { recursive: true, force: true });
  }
});


test('published signal lifecycle endpoints enforce and persist simulation transitions', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'signal-lifecycle-http-'));
  await mkdir(join(cacheDir, 'TrendWorkbench'), { recursive: true });
  let running;
  const asOf = Math.floor(Date.now() / 1000);
  const signal = {
    id: ['BTCUSDT', '5m', 'momentum-burst', asOf, 'long'].join(':'),
    symbol: 'BTCUSDT',
    interval: '5m',
    side: 'long',
    family: 'momentum-burst',
    score: 84,
    coveragePct: 92,
    triggerPrice: 100,
    invalidationPrice: 95,
    targetPrice: 110,
    riskReward: 2,
    asOf,
    reasons: ['Lifecycle integration test'],
    warnings: [],
    status: 'watch',
    entryStatus: 'waiting',
  };

  try {
    running = await startServer(cacheDir);
    const published = await fetch(`${running.origin}/api/short-term-signals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ signals: [signal] }),
    });
    assert.equal(published.status, 200);
    const publishedBody = await published.json();
    assert.equal(publishedBody.inserted, 1);
    assert.equal(publishedBody.signals[0].status, 'waiting_entry');

    // The HTTP publish and entry requests can share one millisecond on a fast
    // runner; lifecycle timestamps must be strictly later than generation.
    await new Promise(resolve => setTimeout(resolve, 5));
    const entry = await fetch(
      `${running.origin}/api/short-term-signals/${encodeURIComponent(signal.id)}/entry`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ price: 100 }),
      }
    );
    assert.equal(entry.status, 200, await entry.clone().text());
    const entryBody = await entry.json();
    assert.equal(entryBody.simulationOnly, true);
    assert.equal(entryBody.record.status, 'entered');
    assert.equal(entryBody.paper.allowed, true);
    assert.equal(entryBody.paperSummary.mode, 'paper-only');
    assert.equal(entryBody.paperSummary.openPositions, 1);

    await new Promise(resolve => setTimeout(resolve, 5));
    const settlement = await fetch(
      `${running.origin}/api/short-term-signals/${encodeURIComponent(signal.id)}/settlement`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ result: 'won', price: 110, reason: 'integration target' }),
      }
    );
    assert.equal(settlement.status, 200);
    const settlementBody = await settlement.json();
    assert.equal(settlementBody.record.status, 'won');
    assert.equal(settlementBody.stats.winRateSampleSize, 1);
    assert.equal(settlementBody.stats.winRatePct, 100);
    assert.equal(settlementBody.paper.status, 'closed');
    assert.equal(settlementBody.paperSummary.closed, 1);
    assert.ok(settlementBody.paperSummary.equity > settlementBody.paperSummary.initialEquity);

    const paper = await fetch(`${running.origin}/api/paper-trading`);
    assert.equal(paper.status, 200);
    const paperBody = await paper.json();
    assert.equal(paperBody.summary.mode, 'paper-only');
    assert.equal(paperBody.trades.length, 1);
    assert.equal(paperBody.trades[0].status, 'closed');

    const listed = await fetch(`${running.origin}/api/short-term-signals?limit=10`);
    assert.equal(listed.status, 200);
    const listedBody = await listed.json();
    assert.equal(listedBody.signals.length, 1);
    assert.equal(listedBody.signals[0].exit_price, 110);
    assert.equal(listedBody.stats.wins, 1);
    assert.equal(listedBody.stats.losses, 0);
  } finally {
    if (running) await stopServer(running.child);
    await rm(cacheDir, { recursive: true, force: true });
  }
});


test('SIGTERM creates a verified backup inside the isolated test state directory', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'signal-shutdown-backup-'));
  await mkdir(join(cacheDir, 'TrendWorkbench'), { recursive: true });
  let running;

  try {
    running = await startServer(cacheDir);
    const health = await fetch(`${running.origin}/health`);
    assert.equal(health.status, 200);

    await stopServer(running.child);
    running = null;

    const backupDirectory = join(cacheDir, 'TrendWorkbench', 'backups');
    const backups = (await readdir(backupDirectory)).filter(name => name.endsWith('.sqlite'));
    assert.equal(backups.length, 1, 'graceful shutdown should create exactly one backup');

    const verifier = createShortTermSignalLedger({
      filename: join(cacheDir, 'TrendWorkbench', 'short-term-signals-v1.sqlite'),
    });
    try {
      const verified = verifier.verifyBackup(join(backupDirectory, backups[0]));
      assert.equal(verified.integrity, 'ok');
      assert.deepEqual(verified.counts, { signals: 0, rejections: 0 });
    } finally {
      verifier.close();
    }
  } finally {
    if (running) await stopServer(running.child);
    await rm(cacheDir, { recursive: true, force: true });
  }
});
