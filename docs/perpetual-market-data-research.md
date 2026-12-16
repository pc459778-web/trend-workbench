# Perpetual derivatives market-data source research

Research date: 2026-12-16

Scope: public, read-only market data for short-term futures research. No account credentials, wallet connection, trading endpoints, or order placement are required for the public endpoints below.

## Findings

### Binance USDⓈ-M Futures

| Evidence | Endpoint | Availability and limits | Design implication |
|---|---|---|---|
| Current open interest | `GET /fapi/v1/openInterest?symbol=...` | Public market-data endpoint; one current snapshot with symbol, openInterest and server time. | Useful for a current snapshot only. It is not a historical series and must not be differenced against an unrelated/stale observation. |
| Historical open-interest statistics | `GET /futures/data/openInterestHist` | Public; periods include 5m, 15m, 30m, 1h, 2h, 4h, 6h, 12h and 1d; max 500 rows; only latest one month; intervals with no trades may be omitted. | Suitable for short-window research, but missing rows are real gaps. Do not interpolate or convert missing records to zero. |
| Funding history | `GET /fapi/v1/fundingRate` | Public; up to 1,000 rows; time-window pagination; ascending response. | Can reconstruct settlement history, but funding is a discrete settlement series, not a continuously sampled rate. Respect each fundingTime and rateType. |
| Current funding / mark context | `GET /fapi/v1/premiumIndex` | Public current premium-index response includes mark/index price, last funding rate, next funding time and server time. | Label as current/forecast context; do not treat it as settled historical funding. |
| Liquidation evidence | Public liquidation-feed coverage not established in this review. The documented `forceOrders` endpoints surfaced are account/user-data history, not a complete public market liquidation tape. | Do not build a market-wide liquidation-flow feature from account force-order history. | Mark unavailable until a public, exchange-documented feed with coverage semantics is verified. |

Primary documentation:
- https://developers.binance.com/docs/derivatives/usds-margined-futures/market-data/rest-api/Open-Interest
- https://developers.binance.com/docs/derivatives/usds-margined-futures/market-data/rest-api/Open-Interest-Statistics
- https://developers.binance.com/docs/derivatives/usds-margined-futures/market-data/rest-api/Get-Funding-Rate-History
- https://developers.binance.com/docs/derivatives/usds-margined-futures/market-data/rest-api/Mark-Price

### OKX

| Evidence | Endpoint | Availability and limits | Design implication |
|---|---|---|---|
| Current open interest | `GET /api/v5/public/open-interest` | Public; current snapshot by instrument type / instrument ID. | Snapshot only; timestamp and instrument identity must be retained. |
| Historical contract open interest | `GET /api/v5/rubik/stat/contracts/open-interest-history` | Public; latest 1,440 entries; max 100 per request; periods include 5m, 15m, 30m, 1H, 2H and 4H, plus longer periods. | Useful for short-term OI history, but pagination is bounded by the latest 1,440 records. Retain the exact period and units (contracts, coin, USD). |
| Funding history | `GET /api/v5/public/funding-rate-history` | Public; up to three months; max 400 rows per request; supports before/after pagination. Response includes predicted fundingRate and realizedRate. | Store predicted and realized rates separately. Use realizedRate for historical settlement evaluation; never substitute a predicted rate for a settled value. |
| Liquidation events | Public WebSocket `liquidation-orders` channel for SWAP/FUTURES/MARGIN/OPTION. | Documentation explicitly says recent liquidation orders do not represent the total number of OKX liquidations. No historical REST backfill was established in this review. | Treat as partial event observations only; gaps, reconnects and exchange coverage must be visible. Never label event counts as total market liquidations. |

Primary documentation:
- https://www.okx.com/docs-v5/en/#public-data-rest-api-get-open-interest
- https://www.okx.com/docs-v5/en/#trading-statistics-rest-api-get-contract-open-interest-history
- https://www.okx.com/docs-v5/en/#public-data-rest-api-get-funding-rate-history
- https://www.okx.com/docs-v5/en/#websocket-api-public-channel-liquidation-orders-channel

## Cross-exchange data contract requirements

Before adding an adapter, normalize only after preserving raw exchange identity and units:

- `venue`: Binance or OKX; never merge raw OI, funding, or liquidation values across venues without an explicit aggregation methodology.
- `instrumentId`: exact perpetual contract identifier (for example, Binance `BTCUSDT` versus OKX `BTC-USDT-SWAP`); never assume symbols are interchangeable.
- `metric`: `open_interest`, `funding_rate`, or `liquidation_event`.
- `value` and `unit`: preserve native contract/coin/USD units and rate representation.
- `observedAt` / `periodEnd`: distinguish server observation time from bar/settlement time.
- `sourcePeriod`, `isSettled`, `coverage`, `limited`, `warnings`: explicit metadata for sampling and gaps.

Fail closed on malformed, stale, future, out-of-order, mixed-instrument, mixed-venue, or missing data. Missing intervals remain gaps, not zero. Funding is a settlement event series; OI is a position stock, not directional flow by itself. A rise in OI does not identify whether new positions are net long or net short. Liquidation feeds are venue-specific and may be partial.

## Recommended implementation order

1. Add a read-only OKX OI-history adapter first: documented 5m+ series, timestamped and unit-labelled. Validate pagination, maximum history, sparse intervals, and instrument mapping.
2. Add Binance OI-history as a second independent adapter: explicitly cap expectations to one month / 500 records and preserve omitted no-trade intervals as gaps.
3. Add funding history for both venues, with separate predicted and realized fields and variable settlement interval handling.
4. Do not implement a cross-venue liquidation score yet. First build a reconnect-aware OKX event recorder and display its partial-coverage status; Binance public total-market coverage remains unverified here.
5. Backtest each feature as incremental evidence against price/volume-only baselines. Do not double-count OI, funding and price effects, and do not convert a raw score into win probability.

All of the above is source capability research, not confirmation that the app has connected to these feeds or that a strategy has predictive edge.

## Local OI/price context prototype

A pure evaluator has been added at `work/chan-market/lib/perpetual-positioning.ts` with tests at `work/chan-market/tests/perpetual-positioning.test.ts`.

- It accepts normalized USD-denominated OI observations and explicitly closed price candles.
- Every observation must match the same venue, exact instrument ID, candle period-end timestamp and explicit interval cadence.
- It rejects mixed venues/instruments, future or malformed data, non-monotonic records, missing OI periods and candle cadence gaps.
- It reports four descriptive quadrants (price up/down × OI up/down) plus flat/unavailable.
- The output deliberately does not say "new longs" or "new shorts": every open contract has both sides, and aggregate OI alone cannot identify directional positioning.
- It is a library prototype only. No Binance/OKX adapter or UI connection has been made yet; source data remains unavailable to the live workbench until adapters are implemented and tested.

## Public OI adapter implementation status

Read-only adapters now exist at `work/chan-market/lib/perpetual-open-interest-feed.ts`:

- Binance USDⓈ-M `/futures/data/openInterestHist`: parses `sumOpenInterestValue` as USD and millisecond `timestamp` as the period timestamp; accepts up to 500 rows.
- OKX `/api/v5/rubik/stat/contracts/open-interest-history`: parses the documented tuple `[ts, oi, oiCcy, oiUsd]` and specifically uses index 3 (`oiUsd`), not the coin-denominated index 2; accepts up to 100 rows.
- Both adapters are public GET-only, support injected fetch/AbortSignal for tests, reject future/duplicate/malformed records and return unavailable with warnings on HTTP/API errors.
- They sort valid response rows chronologically and retain exact venue/instrument identity. They do not silently fill missing timestamps.
- Adapter tests mock the HTTP response. Passing tests proves parser behavior only; it does not prove the user's network can reach the exchanges or that the live API is currently returning data.

## Public funding-history adapter implementation status

Read-only adapters now exist at `work/chan-market/lib/perpetual-funding-feed.ts`:

- Binance USDⓈ-M `/fapi/v1/fundingRate`: historical settlement events are normalized into `realizedRate`; no forecast is fabricated.
- OKX `/api/v5/public/funding-rate-history`: `fundingRate` is retained as the forecast/published rate and `realizedRate` is retained separately when explicitly present. Missing realized values remain null.
- Both are public GET-only, exact-instrument scoped, sorted by settlement timestamp, and reject future, duplicate, malformed, or mismatched records.
- Adapter tests use mocked HTTP responses; live connectivity and data coverage are not claimed.

The OKX documentation says its historical endpoint provides up to three months and returns forecast and actual rates separately. The current funding endpoint also identifies the settlement state and may use non-standard intervals, so settlement cadence must be read from exchange timestamps rather than assumed to be eight hours.

### Timestamp alignment safety note

Price candles in the workbench use period-open timestamps. Binance OI statistics documents its timestamp as the period end, so its adapter labels the timestamp basis `candle_close`; the OI/price evaluator aligns it to `candle.time + intervalSeconds - 1`. OKX's OI history documentation describes the tuple timestamp but does not explicitly state whether it is the candle open or close. The OKX adapter therefore labels it `unknown`, and the evaluator refuses to align it until this convention is verified. This deliberately leaves OKX OI history fetchable for inspection but unavailable for price/OI quadrant scoring.

## Local read-only API endpoints

The packaged local workbench now exposes two GET-only endpoints, backed by the exchange adapters:

- `/api/perpetual/open-interest?venue=Binance&instrumentId=BTCUSDT&period=5m&limit=100`
- `/api/perpetual/open-interest?venue=OKX&instrumentId=BTC-USDT-SWAP&period=5m&limit=100`
- `/api/perpetual/funding-history?venue=Binance&instrumentId=BTCUSDT&limit=100`
- `/api/perpetual/funding-history?venue=OKX&instrumentId=BTC-USDT-SWAP&limit=100`

The route validates venue-specific instrument formats, supported periods and per-exchange limits before making a request. Upstream requests have a 12-second abort deadline. Only public GET requests are used; no API key, wallet, account permission, order endpoint or trade action is involved. Inputs are query parameters only and the existing server remains read-only except for the separately allow-listed local spot archive POST.

The endpoint is now available to the packaged local server. It is not yet wired into the market-analysis UI; live exchange reachability from the user's phone has not been tested. The OKX OI timestamp remains `unknown`, so the positioning evaluator continues to refuse price/OI alignment for those rows.

### Workbench panel integration

The analysis rail now has a read-only perpetual context panel for live crypto USDT pairs. It lets the user select Binance or OKX, polls the public OI and funding-history endpoints once per minute, and supports manual refresh. It displays the latest USD OI snapshot, change across the returned sample window, and the latest published/settled funding fields separately.

The panel does not blend venues, does not request data during replay/imported-data mode, and does not add OI or funding values to the existing signal score. The OI percentage is only the change between the first and last returned samples; it is not an independently validated signal or long/short positioning estimate. OKX OI remains explicitly marked as timestamp-unverified.

### OI history coverage and display safeguards

The Binance USDⓈ-M Open Interest Statistics documentation explicitly defines `timestamp` as the period end time, and notes that intervals with no trades may be omitted rather than backfilled. The adapter records this documented end-of-period basis, retains the missing timestamps as gaps, and estimates gap count / missing slots / coverage from the selected sampling interval. It never inserts synthetic OI observations.

The UI suppresses the first-to-last OI percentage change whenever the returned history contains a missing interval. It still shows the latest OI USD observation, with a visible warning about gaps. Reaching the API row limit is flagged as a potentially truncated history window. The actual exchange OI period is displayed separately from the selected chart interval (for example, a 1m chart uses a 5m OI series).

OKX OI remains timestamp-basis unknown. Its timestamps may be used for same-source interval-gap diagnostics only; they are not aligned to candles or used in the price/OI quadrant evaluator. No score contribution is made by the panel.

### Public futures long/short ratio adapters

The workbench now has a read-only `GET /api/perpetual/long-short-ratio` endpoint.

- Binance uses `GET /futures/data/globalLongShortAccountRatio`, which is public and returns the all-trader account ratio plus long/short account shares. The adapter only uses this public series. Binance top-trader account and position ratio endpoints require an `X-MBX-APIKEY`; they are intentionally not requested and the UI does not ask the user for a key.
- OKX supports three separate public series: contract-wide account ratio (`long-short-account-ratio-contract`), top-trader account ratio (`long-short-account-ratio-contract-top-trader`), and top-trader position ratio (`long-short-position-ratio-contract-top-trader`). Top traders are defined by OKX as the top 5% by open position value. These are different statistical populations and must not be merged.
- OKX returns a ratio rather than raw account shares. The UI derives long/short proportions mathematically from the ratio and labels them as derived; Binance shares are labelled exchange-reported.
- Binance timestamps are documented as period end. OKX documents millisecond timestamps but this adapter conservatively labels their interval alignment unknown. Neither OKX ratios nor their derived shares are joined to candle closes or fed into the trend score.
- The adapters reject future, malformed, duplicate, non-positive and wrong-instrument records, retain gaps, estimate missing intervals, and never interpolate. Binance history is limited to the latest 30 days and up to 500 records. OKX top-trader endpoints document a maximum of 100 rows per request and up to 1,440 recent entries; historical availability varies by series and period.
- The panel refreshes these read-only series alongside OI and funding. Binance top-trader series are explicitly shown as not connected because the official endpoints require an API key. No API credentials, wallet, account positions, or trading permissions are requested.

These ratios measure account counts or aggregate position ratios, not net market-wide capital flow, and can remain crowded in one direction for long periods. They are sentiment context only; no directional score contribution is enabled before independent out-of-sample validation.

### Long/short ratio freshness guard

Both venue adapters now calculate raw latest-observation age against the request `asOf` and mark the feed stale when that age exceeds two configured source periods. Stale observations remain visible for diagnosis but are explicitly labelled expired in the panel and accompanied by a warning; they are not silently presented as current. For OKX, this is only elapsed time since the returned timestamp: the timestamp's candle-boundary semantics remain unknown, so this age check does not validate alignment to a completed period or to price candles. No ratio is added to the trend score.

### Long/short crowding percentile prototype

A descriptive evaluator now compares the latest long/short ratio with the preceding 99 observations from the exact same venue, contract, period series and sampling cadence. It requires at least 100 valid observations, rejects stale feeds, mixed identity, future or non-monotonic timestamps and gaps larger than two expected periods, and reports empirical percentile, baseline median and recent six-observation change separately. The 90th/10th percentile labels are relative to that instrument's own recent sample; they are not universal thresholds, liquidation predictions, or trade signals. The UI requests up to 100 ratio rows (within both venue request limits). This diagnostic is not aligned to spot candles or OI and is not included in the trend score. It is a prototype pending out-of-sample testing.

### OI/price alignment freshness hardening

The reusable Binance OI/price quadrant evaluator now requires every candle's full interval to have elapsed at the supplied analysis cutoff, even when a fixture or upstream source marks it closed. It also rejects a latest closed candle older than two chart intervals. This prevents stale historical OI/candle pairs or prematurely labelled closed bars from being reported as current context. The evaluator still requires explicitly verified timestamp basis and exact per-period matches; OKX OI remains unavailable for alignment while its basis is unknown. This evaluator is not yet connected to the live panel or trend score.

### Synchronized OI and global account-ratio diagnostic

A descriptive cross-metric evaluator now compares the Binance USD-denominated OI series with the Binance global account long/short ratio series only when both have documented period-end semantics, the same contract and venue, and exact matching timestamps for each of the latest six observations. It rejects OKX (timestamp-boundary semantics remain unknown), stale feeds, mixed series, future or duplicate timestamps, missing intervals, and near-match timestamps. It reports OI percentage change and account-ratio percentage change separately, with descriptive co-movement labels. Rising account ratio means the account-count ratio moved toward long accounts; it does not mean net long capital entered, and OI expansion is paired position stock rather than directional flow. The panel displays this as context only; it is not combined with spot energy, price signals, or the trend score. Prototype thresholds require out-of-sample validation.

### OI/account-ratio relation input validation

The synchronized OI/account-ratio diagnostic additionally rejects negative feed-age values, non-integer analysis cutoffs and mixed OI timestamp-basis records, even if the numerical timestamps happen to match. The panel labels the supported Binance USDⓈ-M source and displays the exact matched sample count and time window. These safeguards do not change the diagnostic into a directional signal.
