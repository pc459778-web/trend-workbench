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
