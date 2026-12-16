# AI Quant Research and Execution Roadmap

## Goal

Evolve the existing Trend Workbench into a research, validation, and paper-execution system without replacing its current charting, Chan-structure analysis, forecast journal, or direction scorecard. Work only on the `ai-chatgpt-bridge` branch until the user explicitly approves a phone update or a merge.

## Existing capabilities to reuse

- Market snapshots, source timestamps, delay notices, warnings, and candle availability cutoffs.
- Historical replay and forecast cutoff helpers.
- Chan analysis, multi-timeframe context, forecast journal, direction scorecard, and feed-health checks.
- Current AI handoff exports the selected instrument, interval, feed metadata, up to 80 completed candles, replay state, and analysis summary.

## Architecture boundaries

1. **Research agent (read-only):** consumes a frozen, timestamped market snapshot and produces hypotheses with evidence references, invalidation conditions, and uncertainty. It cannot place orders or mutate market data.
2. **Strategy and backtest service (deterministic):** runs versioned rules against historical OHLCV with chronological train/validation/test partitions. Every signal is evaluated only with information available at that timestamp. Fees, spread, slippage, missing bars, and execution assumptions are explicit.
3. **Independent reviewer (read-only):** receives the strategy specification and out-of-sample results, checks leakage, sample size, concentration, robustness, and operational assumptions, and returns PASS / REVISE / REJECT with reasons. It cannot edit the strategy or its own evidence.
4. **Paper execution engine (deterministic):** consumes approved signals only. It simulates order lifecycle, partial fills, fees, latency, and rejects. No exchange credentials and no live order endpoint in the initial phases.
5. **Risk gateway:** enforces max position/notional, max daily loss, max open orders, stale-data rejection, duplicate-order idempotency, kill switch, and explicit user approval before any future live-trading capability.
6. **Observability:** append-only decision and order events, reproducible run IDs, source timestamps, strategy version, reviewer result, and exportable reports.

## Phased delivery

### Phase 0 — Baseline and safety contract
- Preserve current workbench behavior and current stable phone installation.
- Keep all development on `ai-chatgpt-bridge`; never update the phone automatically.
- Record data provenance, replay cutoffs, and the no-live-orders boundary.

### Phase 1 — Research workspace
- Add a structured research record: hypothesis, evidence, timeframe, source/time, invalidation, confidence rationale, and unresolved questions.
- Keep AI output advisory and read-only.
- Save and export research records locally; do not require an API key for manual ChatGPT handoff.

### Phase 2 — Deterministic backtesting
- Define a versioned strategy interface and deterministic event-driven simulator.
- Enforce chronological splits and point-in-time data access.
- Include fees, spread, slippage, and conservative same-bar stop/target handling.
- Report trade count, exposure, drawdown, expectancy, profit factor, and uncertainty; never present a backtest as a forecast.

### Phase 3 — Independent strategy review
- Reviewer receives immutable strategy and test artifacts.
- Test for look-ahead, survivorship, overfitting, parameter sensitivity, regime concentration, and inadequate sample size.
- Failed or incomplete reviews cannot advance to paper execution.

### Phase 4 — Paper execution
- Simulated orders only, with explicit risk limits and kill switch.
- Test reconnects, stale feeds, duplicate messages, partial fills, and process restarts.
- Keep execution logic independent from AI calls.

### Phase 5 — Optional live execution (not authorized)
- Not part of the current implementation.
- Requires a separate explicit decision, threat model, exchange-specific review, secret-management design, and user-controlled approval.
- Never request or store exchange passwords, seed phrases, or withdrawal permissions.

## Non-negotiable correctness rules

- No future candles, revised values, or hidden replay data in research or backtests.
- Distinguish confirmed observations, derived metrics, hypotheses, and unknowns.
- Missing or stale market data blocks new simulated orders.
- Every result is reproducible from a frozen input snapshot and versioned code.
- AI is never in the order-submission hot path and never bypasses deterministic risk checks.
- No claim of profitability or guaranteed performance.

## Acceptance gates

- Existing `typecheck`, tests, and build remain green.
- Add unit tests for point-in-time candle access, split boundaries, fee/slippage accounting, and order idempotency.
- Add adversarial tests proving replay cannot access candles after its cutoff.
- No phone installation or main-branch merge until the user reviews the release and explicitly agrees.
