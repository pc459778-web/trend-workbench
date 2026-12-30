import {displayQuoteSequence, selectQuoteOverlay, type QuoteSequence, type SourceQuote} from './quote-overlay.ts';
import type {MarketData} from './market-types';

/** Select the latest trade, while preserving the history-compatible OHLCV independently. */
export function displayTransportQuote(
  data: MarketData, sequence: QuoteSequence | null, pollStatus: string | undefined,
  trade: SourceQuote | null, streamConnected: boolean, nowMs: number,
) {
  const overlay = displayQuoteSequence(data, sequence, nowMs);
  const tick = selectQuoteOverlay(data, trade, nowMs);
  const pollQuote = pollStatus === 'quote' ? overlay.quote : null;
  const watermark = sequence?.watermark ?? -Infinity;
  const useTick = Boolean(tick && (tick.time > watermark ||
    tick.time === watermark && (streamConnected || !pollQuote)));
  // A failed poll must not make an older stream receipt replace a newer trade.
  const quote = useTick ? tick : pollQuote;
  const raw = useTick ? trade : sequence?.quote;
  const provider = quote && raw && typeof raw === 'object' && 'provider' in raw &&
    typeof raw.provider === 'string' ? raw.provider : undefined;
  let transport: 'stream' | 'poll' | 'last' | undefined;
  if (quote) transport = useTick ? streamConnected ? 'stream' : 'last' : 'poll';
  const keepBar = pollStatus === 'quote' || pollStatus === 'stale' || pollStatus === 'unavailable';
  return {quote, provider, transport, candle: keepBar ? overlay.candle : undefined,
    detachedCandle: pollQuote ? overlay.detachedCandle : undefined,
    detachedAt: pollQuote ? overlay.detachedAt : undefined,
    candleObservedAt: (keepBar && overlay.candle) || pollQuote ? overlay.candleObservedAt : undefined,
    status: quote ? 'quote' : pollStatus === 'quote' ? 'stale' : pollStatus};
}

export function quotePollDelay(status: string, equity: boolean, startedAt: number, finishedAt: number) {
  if (status === 'quote' && equity) return Math.max(500, 3000 - Math.max(0, finishedAt - startedAt));
  // Wake on a minute boundary so a regular open or lunch reopening is picked up promptly.
  if (status === 'closed' && equity) return 60000 - finishedAt % 60000 + 100;
  if (status === 'quote') return 5000;
  if (status === 'stale') return equity ? 5000 : 10000;
  if (status === 'unavailable') return 15000;
  if (status === 'closed' || status === 'unconfigured') return 60000;
  return 30000;
}
