import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface OkxOpenInterestSample {
  instId: 'BTC-USDT-SWAP';
  oi: string;
  oiCcy: string;
  oiUsd: string;
  ts: string;
  time: number;
  timestampBasis: 'unknown';
}

interface PersistedState {
  version: 1;
  instId: 'BTC-USDT-SWAP';
  timestampBasis: 'unknown';
  samples: OkxOpenInterestSample[];
}

export interface CollectorDiagnostics {
  running: boolean;
  polling: boolean;
  polls: number;
  successes: number;
  errors: number;
  duplicates: number;
  lastError: string | null;
  lastSampleTs: string | null;
  lastPollAt: number | null;
  sampleCount: number;
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
type TimerHandle = ReturnType<typeof setInterval>;

interface TimerAdapter {
  setInterval(callback: () => void, ms: number): TimerHandle;
  clearInterval(handle: TimerHandle): void;
}

export interface OkxOpenInterestCollectorOptions {
  storageDir: string;
  intervalMs?: number;
  fetcher?: Fetcher;
  now?: () => number;
  timers?: TimerAdapter;
  maxSamples?: number;
}

const INST_ID = 'BTC-USDT-SWAP' as const;
const ENDPOINT = 'https://us.okx.com/api/v5/public/open-interest?instType=SWAP&instId=BTC-USDT-SWAP';

function validDecimal(value: unknown): value is string {
  if (typeof value !== 'string' && typeof value !== 'number') return false;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0;
}

function validTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' && typeof value !== 'number') return false;
  return /^\d+$/.test(String(value)) && Number.isFinite(Number(value)) &&
    Number(value) > 0;
}

export function createOkxOpenInterestCollector(
  options: OkxOpenInterestCollectorOptions,
) {
  if (!options.storageDir?.trim()) {
    throw new Error('storageDir is required; shared cache is not an allowed default');
  }

  const intervalMs = Math.max(1_000, Math.floor(options.intervalMs ?? 60_000));
  const maxSamples = Math.max(1, Math.floor(options.maxSamples ?? 10_000));
  const fetcher: Fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now;
  const timers: TimerAdapter = options.timers ?? {
    setInterval: (callback, ms) => setInterval(callback, ms),
    clearInterval: (handle) => clearInterval(handle),
  };
  const file = join(options.storageDir, 'BTC-USDT-SWAP.json');

  let samples: OkxOpenInterestSample[] = [];
  let timer: TimerHandle | null = null;
  let polling = false;
  let loaded = false;
  let lastError: string | null = null;
  let polls = 0;
  let successes = 0;
  let errors = 0;
  let duplicates = 0;
  let lastPollAt: number | null = null;

  async function load() {
    if (loaded) return;
    await mkdir(options.storageDir, { recursive: true, mode: 0o700 });
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8')) as PersistedState;
      if (parsed.version === 1 && parsed.instId === INST_ID &&
          Array.isArray(parsed.samples)) {
        samples = parsed.samples.filter((item) =>
          item?.instId === INST_ID &&
          validDecimal(item.oi) &&
          validDecimal(item.oiCcy) &&
          validDecimal(item.oiUsd) &&
          validTimestamp(item.ts) &&
          item.time === Number(item.ts) &&
          item.timestampBasis === 'unknown'
        );
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    loaded = true;
  }

  async function persist(nextSamples: OkxOpenInterestSample[] = samples) {
    const state: PersistedState = {
      version: 1,
      instId: INST_ID,
      timestampBasis: 'unknown',
      samples: nextSamples.slice(-maxSamples),
    };
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(state), { mode: 0o600 });
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true }).catch(() => undefined);
    }
  }

  async function poll(): Promise<void> {
    if (polling) return;
    polling = true;
    polls += 1;
    lastPollAt = now();
    try {
      await load();
      const response = await fetcher(ENDPOINT, {
        method: 'GET',
        credentials: 'omit',
        redirect: 'error',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(7_000),
      });
      if (!response.ok) throw new Error(`OKX HTTP ${response.status}`);

      const payload = await response.json() as {
        code?: string;
        msg?: string;
        data?: Array<{
          instId?: unknown;
          oi?: unknown;
          oiCcy?: unknown;
          oiUsd?: unknown;
          ts?: unknown;
        }>;
      };

      if (payload.code !== '0' || !Array.isArray(payload.data)) {
        throw new Error(`OKX response error: ${String(payload.code ?? 'invalid')} ${String(payload.msg ?? '')}`);
      }

      const row = payload.data.find((item) => item?.instId === INST_ID);
      if (!row || !validDecimal(row.oi) || !validDecimal(row.oiCcy) ||
          !validDecimal(row.oiUsd) || !validTimestamp(row.ts)) {
        throw new Error('OKX open-interest payload is missing valid oi/oiCcy/oiUsd/ts');
      }

      const ts = String(row.ts);
      if (samples.some((item) => item.ts === ts)) {
        duplicates += 1;
        successes += 1;
        lastError = null;
        return;
      }

      const sample: OkxOpenInterestSample = {
        instId: INST_ID,
        oi: String(row.oi),
        oiCcy: String(row.oiCcy),
        oiUsd: String(row.oiUsd),
        ts,
        time: Number(ts),
        timestampBasis: 'unknown',
      };

      const nextSamples = [...samples, sample]
        .sort((a, b) => a.time - b.time)
        .slice(-maxSamples);
      await persist(nextSamples);
      samples = nextSamples;
      successes += 1;
      lastError = null;
    } catch (error) {
      errors += 1;
      lastError = error instanceof Error ? error.message : String(error);
    } finally {
      polling = false;
    }
  }

  async function start(): Promise<void> {
    if (timer !== null) return;
    await load();
    timer = timers.setInterval(() => {
      void poll();
    }, intervalMs);
    void poll();
  }

  function stop(): void {
    if (timer !== null) {
      timers.clearInterval(timer);
      timer = null;
    }
  }

  async function getSamples(): Promise<OkxOpenInterestSample[]> {
    await load();
    return samples.map((sample) => ({ ...sample }));
  }

  function getDiagnostics(): CollectorDiagnostics {
    return {
      running: timer !== null,
      polling,
      polls,
      successes,
      errors,
      duplicates,
      lastError,
      lastSampleTs: samples.length ? samples[samples.length - 1].ts : null,
      lastPollAt,
      sampleCount: samples.length,
    };
  }

  return { poll, start, stop, getSamples, getDiagnostics };
}
