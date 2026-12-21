import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOkxOpenInterestCollector } from '../lib/okx-open-interest-collector.ts';

const payload = (ts = '1797700000123') => ({
  code: '0',
  data: [{ instId: 'BTC-USDT-SWAP', oi: '123.4', oiCcy: '12.3', oiUsd: '999999', ts }],
});
const response = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200 });
async function tempDir() {
  return mkdtemp(join(tmpdir(), 'okx-oi-test-'));
}

test('采集真实字段，使用OKX ts而非本机时钟', async () => {
  const dir = await tempDir();
  try {
    const collector = createOkxOpenInterestCollector({
      storageDir: dir, now: () => 555,
      fetcher: async () => response(payload()),
    });
    await collector.poll();
    const [sample] = await collector.getSamples();
    assert.equal(sample.ts, '1797700000123');
    assert.equal(sample.time, 1797700000123);
    assert.equal(sample.oi, '123.4');
    assert.equal(sample.oiCcy, '12.3');
    assert.equal(sample.oiUsd, '999999');
    assert.equal(sample.timestampBasis, 'unknown');
    assert.equal(collector.getDiagnostics().lastPollAt, 555);
    const saved = JSON.parse(await readFile(join(dir, 'BTC-USDT-SWAP.json'), 'utf8'));
    assert.equal(saved.samples.length, 1);
    assert.equal((await readdir(dir)).some(x => x.endsWith('.tmp')), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('相同交易所ts去重且不重复写入', async () => {
  const dir = await tempDir();
  try {
    const collector = createOkxOpenInterestCollector({
      storageDir: dir, fetcher: async () => response(payload()),
    });
    await collector.poll();
    await collector.poll();
    assert.equal((await collector.getSamples()).length, 1);
    assert.equal(collector.getDiagnostics().duplicates, 1);
    const saved = JSON.parse(await readFile(join(dir, 'BTC-USDT-SWAP.json'), 'utf8'));
    assert.equal(saved.samples.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('拒绝坏数据并记录网络错误', async () => {
  const dir = await tempDir();
  try {
    let mode = 'bad';
    const collector = createOkxOpenInterestCollector({
      storageDir: dir,
      fetcher: async () => {
        if (mode === 'network') throw new Error('network down');
        return response({ code: '0', data: [{ instId: 'BTC-USDT-SWAP', oi: 'NaN', oiCcy: '1', oiUsd: '2', ts: '0' }] });
      },
    });
    await collector.poll();
    assert.equal(collector.getDiagnostics().errors, 1);
    assert.equal((await collector.getSamples()).length, 0);
    mode = 'network';
    await collector.poll();
    assert.equal(collector.getDiagnostics().errors, 2);
    assert.match(collector.getDiagnostics().lastError ?? '', /network down/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('持久化重载及定时器启动停止', async () => {
  const dir = await tempDir();
  let callback: (() => void) | undefined;
  let cleared = false;
  try {
    const fetcher = async () => response(payload());
    const first = createOkxOpenInterestCollector({ storageDir: dir, fetcher });
    await first.poll();
    const second = createOkxOpenInterestCollector({
      storageDir: dir,
      fetcher,
      timers: {
        setInterval: (fn) => {
          callback = fn;
          return setInterval(() => {}, 60_000);
        },
        clearInterval: (handle) => {
          cleared = true;
          clearInterval(handle);
        },
      },
    });
    assert.equal((await second.getSamples()).length, 1);
    await second.start();
    assert.equal(second.getDiagnostics().running, true);
    second.stop();
    assert.equal(second.getDiagnostics().running, false);
    assert.equal(cleared, true);
    assert.equal(typeof callback, 'function');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('写盘失败后相同ts可重试并成功持久化', async () => {
  const dir = await tempDir();
  const target = join(dir, 'BTC-USDT-SWAP.json');
  let first = true;
  try {
    const collector = createOkxOpenInterestCollector({
      storageDir: dir,
      fetcher: async () => {
        if (first) {
          first = false;
          await mkdir(target);
        }
        return response(payload());
      },
    });
    await collector.poll();
    assert.equal(collector.getDiagnostics().errors, 1);
    assert.equal((await collector.getSamples()).length, 0);

    await rm(target, { recursive: true, force: true });
    await collector.poll();

    assert.equal(collector.getDiagnostics().errors, 1);
    assert.equal(collector.getDiagnostics().successes, 1);
    assert.equal((await collector.getSamples()).length, 1);
    const saved = JSON.parse(await readFile(target, 'utf8'));
    assert.equal(saved.samples.length, 1);
    assert.equal(saved.samples[0].ts, '1797700000123');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
