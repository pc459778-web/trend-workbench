# Crypto Market Data Extension

## Existing implementation (verified on `ai-chatgpt-bridge`)

The crypto market is already a first-class market in the workbench. The read-only spot feed in `lib/crypto-sources.ts` supports Binance, OKX, Bitget, Bybit, and Kraken public endpoints. It validates the base/quote identity, keeps each venue's candles separate, prefers a healthy source, and reports the selected venue in `MarketData.source`. The UI already labels the crypto market and exposes the supported candle intervals.

Do not build a second spot-feed stack or silently merge candles from different exchanges.

## Goals

1. Make the selected spot venue and its freshness/limitations more visible in the chart UI.
2. Add a read-only venue comparison view for the same exact pair and quote currency. Each venue must remain an independent series; never splice OHLCV across venues.
3. Add a separate derivatives context panel, initially limited to public data that can be obtained without credentials:
   - funding rate and next funding time;
   - open interest and its observation timestamp;
   - optional mark/index price where the venue exposes it.
4. Start with Binance USDⓈ-M and OKX swaps. Clearly label contract type, settlement currency, venue, timestamp, and unavailable fields. Do not compare unlike contracts as if they were identical.
5. Keep all derivative data contextual: it must not be represented as a confirmed Chan signal or an order instruction.

## Data integrity and safety

- Public market endpoints only. No API keys, account access, balances, order placement, or trading permissions.
- No use of ChatGPT session cookies or credentials.
- Never substitute USD for USDT, or mix spot and perpetual-contract data.
- Display source and as-of time for every feed; surface stale, partial, rate-limited, and unavailable states.
- Keep historical replay bounded to data available at the replay cutoff; do not leak later funding/open-interest observations into earlier replay snapshots.
- If one venue fails, show the other venue with an explicit partial-availability notice rather than inventing or carrying forward values.
- Preserve the existing stock, commodity, and spot-candle paths.

## Delivery sequence

1. Add tested, typed public derivatives adapters and a read-only local endpoint.
2. Add a compact crypto-only panel in the existing workbench, with loading/error/stale states and source timestamps.
3. Add venue comparison only after its independent candle provenance and quote-currency matching are tested.
4. Run typecheck, unit tests, and production build; deploy only as a separate test artifact. Do not overwrite the phone's current working copy without a backup and explicit user confirmation.
