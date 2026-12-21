import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareOkxTradeAge, oldestOkxTrade, createOkxHistoryBackfill } from '../lib/okx-history-backfill.ts';

const identity = {
  instId: 'BTC-USDT-SWAP',
  interval: '5m',
  ctVal: 0.01,
  ctMult: 1,
  boundary: 1_800_000_000_000,
  subscriptionStartedAt: 1_800_000_100_000
};

const trade = (id: string, time: number) => ({
  tradeId: id, time, baseSize: 0.01, side: 'buy' as const
});

test('selects the smallest numeric trade ID when timestamps are identical', () => {
  const page = [
    trade('3321903980', 1_800_000_000_000),
    trade('3321903979', 1_800_000_000_000),
    trade('3321903881', 1_800_000_000_000)
  ];
  assert.equal(oldestOkxTrade(page)?.tradeId, '3321903881');
  assert.ok(compareOkxTradeAge(page[2], page[0]) < 0);
});

test('does not mark history complete before boundary is covered', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'okx-backfill-'));
  try {
    const worker = createOkxHistoryBackfill({ cacheDir: dir });
    const result = await worker.get({
      identity,
      fetchPage: async () => ({
        trades: [trade('a', identity.boundary + 1000)],
        oldestId: 'a',
        oldestTime: identity.boundary + 1000,
        count: 1
      })
    });
    assert.equal(result.complete, false);
    await new Promise(resolve => setTimeout(resolve, 30));
    const files = await readdir(dir);
    assert.equal(files.filter(name => name.endsWith('.json')).length, 1);
    const saved = JSON.parse(await readFile(join(dir, files[0]), 'utf8'));
    assert.equal(saved.complete, false);
    assert.equal(saved.after, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('automatically resumes pagination after the 12-second budget', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'okx-backfill-'));
  let clock = 1_800_001_000_000;
  let calls = 0;
  try {
    const worker = createOkxHistoryBackfill({ cacheDir: dir, now: () => clock });
    const fetchPage = async (after: string | undefined) => {
      calls++;
      if (!after) {
        clock += 13_000;
        return {
          trades: [trade('new', identity.boundary + 5000)],
          oldestId: 'new',
          oldestTime: identity.boundary + 5000,
          count: 100
        };
      }
      return {
        trades: [trade('old', identity.boundary)],
        oldestId: 'old',
        oldestTime: identity.boundary,
        count: 100
      };
    };
    await worker.get({ identity, fetchPage });
    for (let i = 0; i < 30 && calls < 2; i++) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(calls >= 2, 'background worker should automatically fetch the next page');
    const result = await worker.get({ identity, fetchPage });
    assert.equal(result.complete, true);
    assert.equal(result.trades.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('persists cursor and resumes from disk in a new worker', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'okx-backfill-'));
  const workers: ReturnType<typeof createOkxHistoryBackfill>[] = [];
  try {
    const first = createOkxHistoryBackfill({ cacheDir: dir });
    workers.push(first);
    await first.get({
      identity,
      fetchPage: async () => ({
        trades: [trade('first', identity.boundary + 10_000)],
        oldestId: 'first',
        oldestTime: identity.boundary + 10_000,
        count: 100
      })
    });
    await new Promise(resolve => setTimeout(resolve, 50));
    const files = await readdir(dir);
    const saved = JSON.parse(await readFile(join(dir, files[0]), 'utf8'));
    assert.equal(saved.after, 'first');

    const second = createOkxHistoryBackfill({ cacheDir: dir });
    workers.push(second);
    let receivedCursor: string | undefined;
    await second.get({
      identity: { ...identity, subscriptionStartedAt: identity.subscriptionStartedAt + 5000 },
      fetchPage: async after => {
        receivedCursor = after;
        return {
          trades: [trade('second', identity.boundary)],
          oldestId: 'second',
          oldestTime: identity.boundary,
          count: 100
        };
      }
    });
    for (let i = 0; i < 20 && receivedCursor === undefined; i++) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(receivedCursor, 'first');
  } finally {
    await Promise.all(workers.map(worker => worker.close()));
    await rm(dir, { recursive: true, force: true });
  }
});

test('preserves its pagination cursor when the candle boundary advances', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'okx-backfill-'));
  let releaseFirst!: () => void;
  let firstStarted!: () => void;
  const firstPageStarted = new Promise<void>(resolve => { firstStarted = resolve; });
  const firstPageGate = new Promise<void>(resolve => { releaseFirst = resolve; });
  const nextBoundary = identity.boundary + 2000;
  const cursors: (string | undefined)[] = [];
  try {
    const worker = createOkxHistoryBackfill({ cacheDir: dir });
    const fetchPage = async (after?: string) => {
      cursors.push(after);
      if (cursors.length === 1) {
        firstStarted();
        await firstPageGate;
        return {
          trades: [trade('page-1-oldest', identity.boundary + 3000)],
          oldestId: 'page-1-oldest',
          oldestTime: identity.boundary + 3000,
          count: 100
        };
      }
      return {
        trades: [trade('page-2-oldest', nextBoundary)],
        oldestId: 'page-2-oldest',
        oldestTime: nextBoundary,
        count: 100
      };
    };

    await worker.get({ identity, fetchPage });
    await firstPageStarted;
    await worker.get({
      identity: { ...identity, boundary: nextBoundary },
      fetchPage
    });
    releaseFirst();

    let result = await worker.get({
      identity: { ...identity, boundary: nextBoundary },
      fetchPage
    });
    for (let i = 0; i < 40 && !result.complete; i++) {
      await new Promise(resolve => setTimeout(resolve, 25));
      result = await worker.get({
        identity: { ...identity, boundary: nextBoundary },
        fetchPage
      });
    }
    assert.deepEqual(cursors.slice(0, 2), [undefined, 'page-1-oldest']);
    assert.equal(result.complete, true);
    assert.equal(result.trades.length, 2);
  } finally {
    releaseFirst();
    await rm(dir, { recursive: true, force: true });
  }
});

test('refreshes latest history after completion without resetting the old cursor', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'okx-backfill-latest-'));
  let clock = 1_800_001_000_000;
  let calls = 0;
  const worker = createOkxHistoryBackfill({ cacheDir: dir, now: () => clock });
  const fetchPage = async (after?: string) => {
    calls++;
    if (calls === 1) return {
      trades: [trade('newest-initial', identity.boundary + 2000)],
      oldestId: 'newest-initial',
      oldestTime: identity.boundary + 2000,
      count: 100
    };
    if (calls === 2) return {
      trades: [trade('oldest-boundary', identity.boundary)],
      oldestId: 'oldest-boundary',
      oldestTime: identity.boundary,
      count: 100
    };
    assert.equal(after, undefined, 'latest refresh must fetch the first page');
    return {
      trades: [trade('newest-refreshed', identity.boundary + 9000)],
      oldestId: 'newest-refreshed',
      oldestTime: identity.boundary + 9000,
      count: 100
    };
  };
  try {
    await worker.get({ identity, fetchPage });
    for (let i = 0; i < 50 && calls < 2; i++)
      await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(calls, 2, 'historical pagination should reach the boundary');

    clock += 31_000;
    for (let i = 0; i < 50 && calls < 3; i++) {
      await worker.get({ identity, fetchPage });
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(calls, 3, 'completed history should refresh the latest page');

    const result = await worker.get({ identity, fetchPage });
    assert.equal(result.complete, true);
    assert.equal(result.latestFresh, true);
    assert.equal(result.pagesCursor, 'newest-initial');
    assert.ok(result.trades.some(item => item.tradeId === 'newest-refreshed'));
  } finally {
    await worker.close();
    await rm(dir, { recursive: true, force: true });
  }
});
