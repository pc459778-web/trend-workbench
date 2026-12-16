# Spot order-flow confirmation

The workbench already collects public spot trade prints and near-mid order-book depth from Binance and OKX. This layer is distinct from the OHLCV candle-energy proxy.

## Inputs

- Trade flow: individual exchange matches, taker side, quote-currency notional, rolling 60-second window.
- Visible depth: bid and ask notional within 0.25% of midpoint, from the same venue as the trade tape.
- The reader never combines one venue's trades with another venue's book.
- The snapshot records source and observation timestamps; partial/cropped samples are marked.

## Alignment evaluator

`evaluateSpotOrderFlow` emits `aligned`, `divergent`, `weak`, or `unavailable`.

- Aligned bullish: taker buy share >= 55%, bid depth share >= 52%, and at least four of six 10-second buckets agree with the aggregate taker direction.
- Aligned bearish: taker buy share <= 45%, bid depth share <= 48%, and at least four of six 10-second buckets agree with the aggregate taker direction.
- Divergent: taker prints and visible depth show materially opposite skews.
- Weak: at least one side is not directional.
- Unavailable: either source is missing, malformed, stale, future-dated, or inconsistent.

A cropped trade tape or depth snapshot remains explicitly `partial`; it is not promoted to a complete sample.

## Limits and safe use

This is public **spot** market evidence. It does not describe perpetual futures positioning, open interest, funding, liquidation flow, hidden liquidity, or the full order book. Visible orders can be cancelled and may be spoofed. A short rolling window can be noisy. The UI separately compares a complete aligned spot-flow result with the current timeframe outlook and labels agreement or conflict; missing outlook or non-aligned flow remains not comparable. These layers are displayed side-by-side and are not combined into a score. The evaluator is a diagnostic, not an entry trigger or probability estimate.

Do not combine the alignment state into the candle-energy score as an independent confirmation until the two layers have been replay-tested for incremental value, including fees, spread, slippage, latency, and out-of-sample market regimes.


## Absorption candidate (diagnostic only)

When taker flow and near-price depth diverge, the evaluator may label a possible absorption candidate only if a later fresh last-trade price is available:
- Buyer candidate: taker buying dominates, visible ask depth dominates, the largest observed print was a buy, and the later last trade has not cleared that print's price.
- Seller candidate: taker selling dominates, visible bid depth dominates, the largest observed print was a sell, and the later last trade has not broken below that print's price.
- The later print must be at least two seconds after the largest print and fresh at evaluation time. Otherwise absorption is unavailable.
- This is a coarse proxy, not proof of passive institutional absorption or iceberg activity. A displayed order can be cancelled, and the largest print is not necessarily representative. Never treat this label as a reversal signal or trade instruction.
