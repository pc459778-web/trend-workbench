# Short-Term Trend Strategy Research

Updated: 2026-12-16

## Goal

Expand Trend Workbench's research coverage for short-horizon crypto setups. This is a read-only signal/replay research plan, not an execution bot. The Senpi repository is used as a source of hypotheses and publicly inspectable strategy patterns; no proprietary Senpi runtime is required or imported.

## Short-horizon coverage

| Family | Candidate model | Signal timeframe | Context timeframe | Required data | Initial priority |
|---|---|---:|---:|---|---|
| Trend continuation | Multi-timeframe structure + momentum (Gecko/Wolverine/Grizzly patterns) | 5m/15m | 1h/4h | OHLCV; funding/OI optional | P1 |
| Breakout retest | BOS then 0.618 retracement with 0.786 invalidation (Kite pattern) | 15m | 1h/4h | OHLCV | P1 |
| Swing structure continuation | Confirmed higher-high/higher-low or lower-low/lower-high (Bloodhound pattern) | 15m/1h | 4h | OHLCV | P1 |
| RSI reversal confirmation | RSI exits oversold/overbought, turns, and price confirms | 15m/1h | 1h/4h | OHLCV | P2 |
| OI impulse | Rising OI with aligned price move (Otter pattern) | 5m/15m | 1h/4h | OHLCV + OI time series | P2 |
| Liquidation/forced-flow continuation | OI drops sharply, price moves strongly, 5m confirms same direction (Piranha pattern) | 5m | 1h | OHLCV + OI snapshots + preferably L2 depth | P3 |
| Order-book pressure | Bid/ask depth imbalance + momentum confirmation (Marlin pattern) | 5m/15m | 1h | Repeated L2 snapshots + OHLCV | P3 |
| Funding crowding fade | Extreme/persistent funding + price rollover | 15m/1h | 4h | Funding history + OHLCV | P3 |

## Research notes from source review

### Multi-timeframe momentum
- Gecko reads 15m, 1h and 4h candles and uses trend structure, momentum, RSI and funding. Its smart-money cohort input is intentionally absent in its single-asset configuration.
- Wolverine reads 5m/15m/1h/4h candles, funding, OI velocity and BTC 15m/1h momentum. It also applies funding-regime/persistence and structural gates.
- Grizzly uses a similar 5m/15m/1h/4h stack for BTC and adds safeguards against shorting too close to a 24h low or longing too close to a 24h high.
- These are useful design patterns, not evidence of predictive performance. Their source implementations inherit documented historical quirks; do not copy thresholds without independent validation.

### Breakout retest and structure
- Kite detects a break of a confirmed prior swing, defines the impulse leg, waits for a retracement around 0.618, places invalidation beyond 0.786 and can express 1R/2R/3R target geometry. Its source uses 4h context and 15m trigger candles.
- Bloodhound recognizes double tops/bottoms and higher-high/higher-low or lower-low/lower-high continuation. It uses symmetric swing pivots; a pivot must wait for bars on its right before it can be considered confirmed. This avoids look-ahead bias at the cost of later signals.

### Reversal and forced flow
- Salmon does not buy simply because RSI is oversold. It requires RSI to cross back above the oversold threshold, RSI to rise, and the price bar to confirm the turn. The mirror condition applies to shorts.
- Piranha requires OI to unwind quickly, a sufficiently large 1h price move, and a 5m candle still moving in the same direction. OI history is needed; a missing OI observation must mean unavailable, not zero.

## Current implementation fit

The inspected Trend Workbench crypto data contract already provides timestamped OHLCV candles, closed-bar flags, source identity, warnings, and historical coverage. Its public crypto feed is spot candles. It does not currently expose verified perpetual OI history, funding history, liquidation flow, or L2 order-book snapshots.

Therefore:
1. P1 OHLCV-only families can be prototyped against existing historical candles first.
2. Derivatives-dependent families must remain marked unavailable until a real, source-labelled data adapter and historical storage are added.
3. Keep each strategy's raw conditions, score, timeframe, source and invalidation explicit. Do not blend correlated price-structure indicators as if they were independent confirmations.
4. Do not treat a score as a win probability.
5. Use only closed candles for confirmation; label any live/incomplete candle as provisional.
6. Backtests must include fees, spread/slippage assumptions, funding where applicable, and realistic signal delay.
7. Evaluate by market regime and out-of-sample time windows; require adequate sample sizes before showing performance summaries.
8. Every signal must expose invalidation, stale-signal expiry and the reason it was rejected.

## Proposed first prototypes

1. **MTF Momentum Continuation** — 4h directional context, 1h structure agreement, 15m momentum confirmation, 5m trigger/provisional alert. Require closed 15m/1h bars for confirmed state; 5m may be an early-warning layer only.
2. **BOS Retest** — confirmed swing break on 1h/4h, 15m retracement into a configurable zone, invalidation beyond the structure level, R-multiple targets.
3. **Confirmed Swing Trend** — 15m/1h confirmed higher highs and higher lows (or inverse), 4h regime filter, volume expansion as supporting—not mandatory—evidence.
4. **RSI Reversal Cross** — 15m/1h RSI exit from extreme zone plus price confirmation, only when regime filter does not indicate a strong one-way trend.

## Safety and scope

- Analysis and simulation only. No wallet connection, order placement, leverage selection or automatic execution.
- Do not import Senpi runtime defaults such as margin percentage, leverage, daily loss limits or drawdown halts.
- Smart-money/leaderboard observations are weak contextual evidence and must never override price/data-quality gates.
- Missing, stale, incomplete or mismatched-source data must produce `unavailable`/HOLD, never a fabricated neutral value.
