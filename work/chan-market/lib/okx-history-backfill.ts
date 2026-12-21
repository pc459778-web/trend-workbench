import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type OkxBackfillTrade = {
  tradeId: string;
  time: number;
  baseSize: number;
  side: 'buy' | 'sell';
};

export function compareOkxTradeAge(
  a: Pick<OkxBackfillTrade, 'tradeId' | 'time'>,
  b: Pick<OkxBackfillTrade, 'tradeId' | 'time'>
): number {
  if (a.time !== b.time) return a.time - b.time;
  if (/^\d+$/.test(a.tradeId) && /^\d+$/.test(b.tradeId)) {
    const left = BigInt(a.tradeId);
    const right = BigInt(b.tradeId);
    return left < right ? -1 : left > right ? 1 : 0;
  }
  return a.tradeId.localeCompare(b.tradeId, undefined, { numeric: true });
}

export function oldestOkxTrade<T extends Pick<OkxBackfillTrade, 'tradeId' | 'time'>>(
  trades: readonly T[]
): T | undefined {
  let oldest: T | undefined;
  for (const trade of trades) {
    if (!oldest || compareOkxTradeAge(trade, oldest) < 0) oldest = trade;
  }
  return oldest;
}

type State = {
  version: 2;
  identity: string;
  boundary: number;
  after?: string;
  seenCursors: string[];
  oldestTime: number;
  complete: boolean;
  trades: OkxBackfillTrade[];
  updatedAt: number;
  latestUpdatedAt?: number;
  latestTradeIds?: string[];
  error?: string;
};

type Options = {
  cacheDir: string;
  now?: () => number;
};

export type JobInput = {
  identity: {
    instId: string;
    interval: string;
    ctVal: number;
    ctMult: number;
    boundary: number;
    subscriptionStartedAt: number;
  };
  fetchPage: (after: string | undefined, timeoutMs: number) => Promise<{
    trades: OkxBackfillTrade[];
    oldestId: string;
    oldestTime: number;
    count: number;
  }>;
};

export function createOkxHistoryBackfill(options: Options) {
  const now = options.now ?? Date.now;
  const jobs = new Map<string, State>();
  const loading = new Map<string, Promise<State | undefined>>();
  const running = new Set<string>();
  const scheduled = new Map<string, ReturnType<typeof setTimeout>>();
  const tasks = new Set<Promise<void>>();
  let closed = false;

  const identityOf = (value: JobInput['identity']) => {
    const { boundary: _boundary, subscriptionStartedAt: _epoch, ...stable } = value;
    return JSON.stringify(stable);
  };

  const fileOf = (identity: string) =>
    join(options.cacheDir, createHash('sha256').update(identity).digest('hex') + '.json');

  async function load(identity: string): Promise<State | undefined> {
    const existing = jobs.get(identity);
    if (existing) return existing;

    let pending = loading.get(identity);
    if (!pending) {
      pending = (async () => {
        try {
          const parsed = JSON.parse(await readFile(fileOf(identity), 'utf8')) as State;
          if (
            parsed.version !== 2 ||
            parsed.identity !== identity ||
            !Array.isArray(parsed.trades) ||
            !Array.isArray(parsed.seenCursors) ||
            typeof parsed.boundary !== 'number' ||
              !Number.isFinite(parsed.oldestTime)
          ) return undefined;
          jobs.set(identity, parsed);
          return parsed;
        } catch {
          return undefined;
        }
      })();
      loading.set(identity, pending);
    }
    try {
      return await pending;
    } finally {
      loading.delete(identity);
    }
  }

  async function save(state: State) {
    await mkdir(options.cacheDir, { recursive: true });
    const file = fileOf(state.identity);
    const temp = file + '.' + randomUUID() + '.tmp';
    await writeFile(temp, JSON.stringify(state), { mode: 0o600 });
    await rename(temp, file);
  }

  async function run(
    key: string,
    state: State,
    fetchPage: JobInput['fetchPage']
  ) {
    if (running.has(key)) return;
    running.add(key);
    const deadline = now() + 12_000;
    let retryDelay: number | undefined;
    const known = new Set(state.trades.map(item => item.tradeId));
    try {
      // 历史左边界补齐后，独立刷新最新页；不触碰旧分页游标。
      if (state.complete) {
        const remaining = deadline - now();
        if (remaining <= 0) throw new Error('最新成交刷新超时');
        const page = await fetchPage(undefined, Math.min(7000, remaining));
        if (!Number.isInteger(page.count) || page.count < 1 || page.count > 100 ||
            !page.trades.length || page.trades.length > page.count ||
            !page.oldestId || !Number.isFinite(page.oldestTime) ||
            page.trades.some(trade => !trade || !trade.tradeId ||
              !Number.isFinite(trade.time) || !Number.isFinite(trade.baseSize) ||
              trade.baseSize <= 0 || (trade.side !== 'buy' && trade.side !== 'sell'))) {
          throw new Error('最新成交刷新返回空页或无效数据');
        }
        const oldest = oldestOkxTrade(page.trades);
        const oldestTime = oldest?.time ?? NaN;
        if (!oldest || oldest.time !== page.oldestTime || oldest.tradeId !== page.oldestId) {
          throw new Error('最新成交刷新游标与实际记录不一致');
        }
        state.latestTradeIds = page.trades.map(trade => trade.tradeId);
      for (const trade of page.trades) {
          if (!known.has(trade.tradeId)) {
            state.trades.push(trade);
            known.add(trade.tradeId);
          }
        }
        state.latestUpdatedAt = now();
        state.error = undefined;
        state.updatedAt = now();
        await save(state);
        retryDelay = 15_000;
        return;
      }
      for (let pageNo = 0; pageNo < 100; pageNo++) {
        const remaining = deadline - now();
        if (remaining <= 0) { retryDelay = 250; break; }

        const page = await fetchPage(state.after, Math.min(7000, remaining));
        if (!Number.isInteger(page.count) || page.count < 1 || page.count > 100 ||
            !page.trades.length || page.trades.length > page.count ||
            typeof page.oldestId !== 'string' || !page.oldestId ||
            !Number.isFinite(page.oldestTime) ||
            page.trades.some(trade => !trade || typeof trade.tradeId !== 'string' ||
              !trade.tradeId || !Number.isFinite(trade.time) ||
              !Number.isFinite(trade.baseSize) || trade.baseSize <= 0 ||
              (trade.side !== 'buy' && trade.side !== 'sell'))) {
          state.error = '历史分页返回空页或无效游标';
          break;
        }

        const actualOldest = oldestOkxTrade(page.trades);
        const actualOldestTime = actualOldest?.time ?? NaN;
        if (!actualOldest || actualOldestTime !== page.oldestTime || actualOldest.tradeId !== page.oldestId) {
          state.error = '历史分页最早成交时间或游标与实际记录不一致';
          await save(state);
          break;
        }

        for (const trade of page.trades) {
          if (!known.has(trade.tradeId)) {
            state.trades.push(trade);
            known.add(trade.tradeId);
          }
        }

        state.oldestTime = Math.min(state.oldestTime, page.oldestTime);
        if (pageNo === 0) {
        state.latestUpdatedAt = now();
        state.latestTradeIds = page.trades.map(trade => trade.tradeId);
      }
        state.error = undefined;
        state.updatedAt = now();

        if (page.oldestTime <= state.boundary) {
          state.complete = true;
          state.error = undefined;
          await save(state);
          break;
        }

        if (state.seenCursors.includes(page.oldestId) || page.count < 100) {
          state.error = '历史成交尚未覆盖最早目标K线或游标重复';
          await save(state);
          break;
        }

        state.seenCursors.push(page.oldestId);
        state.after = page.oldestId;
        // 每5页检查点保存；轮次结束、错误和覆盖边界仍立即保存。
        if ((pageNo + 1) % 5 === 0) await save(state);
      }
      if (!state.complete && !state.error && retryDelay === undefined) retryDelay = 250;
      if (state.complete && !state.error && retryDelay === undefined) retryDelay = 15_000;
      state.updatedAt = now();
      await save(state);
    } catch (error) {
      state.error = error instanceof Error ? error.message : String(error);
      state.updatedAt = now();
      try { await save(state); } catch {}
      retryDelay = 5_000;
    } finally {
      running.delete(key);
      if (!closed && retryDelay !== undefined && !scheduled.has(key)) {
        const timer = setTimeout(() => {
          scheduled.delete(key);
          startRun(key, state, fetchPage);
        }, retryDelay);
        timer.unref?.();
        scheduled.set(key, timer);
      }
    }
  }

  function startRun(key: string, state: State, fetchPage: JobInput['fetchPage']) {
    if (closed || running.has(key)) return;
    const task = run(key, state, fetchPage);
    tasks.add(task);
    void task.then(() => tasks.delete(task), () => tasks.delete(task));
  }

  async function close() {
    closed = true;
    for (const timer of scheduled.values()) clearTimeout(timer);
    scheduled.clear();
    await Promise.all([...tasks]);
  }

  async function get(input: JobInput) {
    if (closed) throw new Error('OKX history backfill worker is closed');
    const identity = identityOf(input.identity);
    const key = createHash('sha256').update(identity).digest('hex');
    let state = await load(identity);

    if (!state) {
      state = {
        version: 2,
        identity,
        boundary: input.identity.boundary,
        seenCursors: [],
        oldestTime: Number.MAX_SAFE_INTEGER,
        complete: false,
        trades: [],
        updatedAt: now()
      };
      jobs.set(identity, state);
      await save(state);
    }

    const previousBoundary = state.boundary;
    state.boundary = input.identity.boundary;
    if (state.complete && state.oldestTime > state.boundary) state.complete = false;
    if (previousBoundary !== state.boundary) {
      state.updatedAt = now();
      await save(state);
    }
    const latestStale = !state.latestUpdatedAt || now() - state.latestUpdatedAt > 15_000;
    if (latestStale && scheduled.has(key)) {
      clearTimeout(scheduled.get(key)!);
      scheduled.delete(key);
    }
    if ((!state.complete || latestStale) && !running.has(key) && !scheduled.has(key)) {
      startRun(key, state, input.fetchPage);
    }

    return {
      complete: state.complete,
      latestFresh: !!state.latestUpdatedAt && now() - state.latestUpdatedAt <= 30_000,
            latestTradeIds: state.latestTradeIds ?? [],
trades: state.complete ? [...state.trades] : [],
      pagesCursor: state.after,
      error: state.error
    };
  }

  return { get, close };
}
