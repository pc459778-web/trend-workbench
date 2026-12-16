# Local spot-flow snapshot archive

The local workbench records validated public spot snapshots from its existing polling path. This archive is intended for later replay and diagnostics, not trading.

## Storage and limits

- SQLite file: `~/.cache/TrendWorkbench/spot-flow-v1.sqlite` on Linux/Android-like environments, with the platform cache equivalent on Windows/macOS.
- Only public market fields are stored: symbol, venue, observation time, 60-second taker totals and six 10-second buckets, largest print summary, near-price depth notionals, best bid/ask, and latest trade price/time.
- No account data, API keys, wallet information, or private user content is stored.
- Retention is seven days, with a hard cap of 50,000 snapshots across symbols and venues. Oldest observations are pruned first.
- Duplicate symbol/venue/as-of snapshots are ignored. Binance and OKX are separate series and are never merged.

## Local endpoints

- `POST /api/spot-flow-snapshot`: accepts a small JSON snapshot from the same-origin local workbench only. The server validates symbol, venue, timestamps, flow buckets, and book fields before storage. Request bodies are capped at 8 KiB.
- `GET /api/spot-flow-history?symbol=BTCUSDT&source=Binance&before=<unix-seconds>&limit=200`: returns up to 500 chronological snapshots within the retention window.

The local service remains loopback-bound and same-origin guarded. Other endpoints remain read-only; this one POST route is limited to appending validated public market observations.

## Data quality and replay limitations

- Snapshot cadence depends on the local app polling successfully and the market feed responding. Gaps are expected during app suspension, network loss, source cooldowns, or missing feeds.
- A stored snapshot is not a continuous trade tape or synchronized order-book event stream. It is a periodic sample of the current 60-second trade summary and one depth snapshot.
- Do not interpolate gaps, combine venues, or interpret the archive as historical tick-level order flow.
- **Current replay UI:** the Bull vs bear panel can load up to 100 stored snapshots for the currently selected venue and rerun the same `evaluateSpotOrderFlow` evaluator at each snapshot's original `asOf` timestamp. It displays sample count, aligned/divergent counts, latest replay state, directional bucket count, and the latest absorption-candidate label. This is a state replay, not a forward-return or strategy-performance backtest.

Any later performance study must retain venue, as-of timestamps, missing intervals, and partial-sample flags; it must evaluate forward price movement only after each snapshot time, include realistic fees/spread/slippage and latency, and use out-of-sample periods. Do not present state counts as a validated edge, win rate, or profitability.

## Historical flow-price divergence candidates

The replay panel also evaluates a conservative **candidate** for spot flow/price divergence:

- It compares adjacent snapshots from the same symbol and venue, using only the previous and current observation.
- It requires at least three complete snapshots, monotonic observation/trade times, valid prices and flow/depth fields, and no adjacent gap above 15 seconds.
- A bullish candidate requires taker-buy share to strengthen by at least 3 percentage points to at least 55%, price change to remain at or below +0.05%, and visible bid-depth share to be at or below 48% (ask-side depth heavier).
- A bearish candidate is the mirror: taker-buy share weakens by at least 3 percentage points to at most 45%, price change remains at or above -0.05%, and visible bid-depth share is at least 52%.
- Limited, missing, malformed, mixed-venue, future, out-of-order, or widely separated observations are rejected. No missing samples are interpolated.
- The six 10-second buckets and 60-second totals are rolling summaries; adjacent 60-second windows overlap. Candidate counts therefore are not independent events and must not be interpreted as confirmed absorption, trade signals, win rates, or returns.
- The candidate is only a replay diagnostic. Confirmation requires subsequent price behavior after the candidate timestamp and a separate out-of-sample evaluation with realistic costs and latency.

## Forward price follow-through (1m / 3m / 5m)

For each divergence candidate, the replay panel now looks only at observations strictly after the candidate timestamp and measures the first sampled price at or beyond 1, 3, and 5 minutes.

- Each horizon reports eligible observations, pending/incomplete observations, positive directional outcomes, and mean directional raw price change.
- Mean favorable/adverse excursion uses the sampled last-trade prices between candidate and horizon endpoint. It is not a full tick path and can miss intraperiod extremes.
- Same-direction candidates less than 60 seconds apart are de-duplicated, even if an opposite-direction candidate appears between them to reduce repeated counts from overlapping rolling 60-second flow windows.
- If the endpoint is not yet observed, or any sample gap exceeds 15 seconds, that horizon remains pending. No interpolation or earlier-price substitution is allowed.
- Values are raw spot price changes. Fees, spread, slippage, funding, execution latency, and fill assumptions are not deducted; these statistics are not net PnL, win rate, or a validated strategy edge.
- The local archive replay panel loads up to 500 snapshots per query (subject to the server's 500-row limit). Five-minute outcome coverage therefore depends on sufficient uninterrupted collection history.

### Explicit transaction-cost model

The forward evaluator accepts optional, caller-supplied cost assumptions:

- `feeBpsPerSide`: fee rate for one side of the round trip.
- `spreadBps`: full bid/ask spread cost in basis points.
- `slippageBpsPerSide`: estimated slippage for one side.

Estimated round-trip cost is `2 × feeBpsPerSide + spreadBps + 2 × slippageBpsPerSide`. The mean directional raw return is reduced by this cost to produce an estimated mean net return. All inputs must be finite and non-negative.

The UI currently does not assume an exchange fee tier or execution profile and therefore displays net return as unavailable until explicit cost assumptions are supplied. This simple model does not simulate market impact, partial fills, latency, funding, or actual execution. Cost-adjusted estimates remain hypothetical.

- Forward outcome means (raw, MFE/MAE, and cost-adjusted when configured) are withheld until at least 30 eligible, de-duplicated candidate events exist for that horizon. Below the threshold, counts remain visible but averages are shown as insufficient. This is a minimum reporting gate, not a claim that 30 events establish statistical significance or a profitable edge.

### Candidate-time market regime stratification

Divergence candidates now receive a regime label using snapshots available at the candidate timestamp only:

- Requires the immediately preceding one-minute window and 12 earlier one-minute baseline windows, with at least 9 samples per minute and no interval above 15 seconds.
- Current one-minute high-low range above 1.5 times the median of the 12 preceding one-minute ranges is labeled `high_volatility`.
- Otherwise, directional efficiency of at least 0.45 and movement of at least one quarter of the baseline median range is labeled `trend_up` or `trend_down`; remaining observations are `range`.
- If history is insufficient or discontinuous, regime is `unknown`; it is never inferred from future candles.
- Forward 1m/3m/5m results are also split by this candidate-time regime. The same 30-event minimum reporting gate applies separately to each regime and horizon.

These are exploratory, symbol-agnostic thresholds, not validated market-state boundaries. The archive's five-second snapshots are spot observations, not candle closes or perpetual futures data. Regime labels and stratified summaries must be validated out of sample before they influence a trading score.
