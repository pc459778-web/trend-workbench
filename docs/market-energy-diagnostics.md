# Market energy diagnostics

The workbench now exposes a read-only OHLCV energy panel and a reusable energy evaluator.

## What it measures

- **Pressure**: volume-weighted candle body divided by candle range, signed by candle direction. This is a candle-pressure proxy, not exchange aggressor-side volume delta.
- **Recent volume ratio**: mean volume of the latest three closed bars divided by the preceding seventeen-bar mean.
- **Latest-bar volume ratio**: latest closed bar volume divided by the preceding seventeen-bar mean.
- **Efficiency**: absolute net close displacement divided by the sum of absolute close-to-close movements over the twenty-bar window.

All inputs must be explicitly marked closed, contiguous, correctly ordered, valid, and fresh at the supplied analysis cutoff. Missing close-state metadata, future bars, gaps, stale data, zero-volume baselines, and insufficient samples return `unavailable`; the evaluator does not fill missing bars or synthesize neutral values.

## Pattern labels

- `volume_breakout`: the latest close breaks the previous five-bar high/low with elevated latest-bar volume.
- `low_volume_pullback`: recent price movement retraces against the expected direction while recent volume contracts.
- `high_volume_rejection`: elevated volume and a dominant rejection wick indicate that the expected direction met opposing pressure. This blocks supportive classification.
- `exhaustion`: aggregate volume expands sharply while net price progress is very inefficient.
- `none`: no configured pattern is present.

## Interpretation and limits

Thresholds in `MARKET_ENERGY_DEFAULTS` are initial research parameters, not calibrated universal constants. Volume units and behaviour differ across spot crypto, perpetual contracts, equities, and commodities. Validate by instrument, venue, interval, liquidity regime, and out-of-sample period before changing defaults.

OHLCV cannot reveal true buyer-initiated versus seller-initiated trade volume, hidden liquidity, spoofing, order-book replenishment, liquidation flow, or open-interest changes. Those require separate verified data feeds. The energy score is not a win probability and must never independently authorize an order.

The live analysis-rail panel uses the currently selected timeframe. Replay and imported snapshots are intentionally withheld until their timestamp and closed-bar semantics can be guaranteed.
