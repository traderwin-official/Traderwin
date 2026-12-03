# Young Tiger FX scalping entry-quality gate

## Purpose

The scalping signal engine may identify a candidate, but a fast breakout by itself is not sufficient for the worker's entry path. The worker now opts into a stricter liquidity-sweep continuation confirmation. This is a selective filter intended to reduce entries into obvious stop runs; it is not a prediction or a guarantee of profitability.

## Required sequence for a candidate

1. Build structure only from the newest contiguous completed M1 candles. Missing minutes, malformed candles and session gaps are not interpolated.
2. Identify a confirmed two-sided swing pivot. A bullish sweep must trade below the latest confirmed swing low and close back above that level. A bearish sweep must trade above the latest confirmed swing high and close back below it.
3. Wait for continuation after the completed sweep candle. A BUY candidate requires a fresh verified Ask above that candle's high plus a half-spread buffer. A SELL candidate requires a fresh verified Bid below that candle's low minus the same buffer.
4. Continue to require the existing momentum, M5 trend, M15/H1/H4 alignment (when supplied), spread, quote freshness, market-structure conflict, news/calendar and gold-reference gates.
5. Revalidate account, broker quote, position cap, risk, margin and protective SL/TP at the execution boundary. A signal is not execution authorization.

## Fail-closed behavior

- A sweep without reclaim is not confirmation.
- A reclaim without a subsequent quote break is not confirmation.
- A sweep in the opposite direction is not confirmation.
- Missing/stale/crossed bid/ask, malformed or non-contiguous candles, stale higher-timeframe context or a spread filter failure returns WAIT.
- BUY entry analysis uses Ask; SELL entry analysis uses Bid.
- The worker explicitly sets requireLiquiditySweepContinuation=true; the generic signal helper remains configurable so historical analysis/tests can compare the less restrictive breakout model without changing the worker's entry path.

## Testing

Unit tests cover bullish and bearish reclaim-then-break sequences, missing continuation, opposite-side sweeps, unreclaimed sweeps, malformed spread evidence and the worker-strict WAIT path. These are deterministic strategy tests, not historical backtests or broker DEMO execution evidence.

## Execution boundary

The current scalping worker still reports DEMO_PAPER_ONLY_NO_BROKER_ORDERS and uses the Deriv public quote/paper adapter. This entry-quality change does not connect the website scalper to an MT5 account and does not authorize actual MT5 orders. The MT5 EA now polls, parses, journals and acknowledges DEMO START_BOT/STOP_BOT desired-state commands, but those commands only toggle a persisted state latch. The EA still has no broker order submission, position reconciliation, or protective-stop manager. MetaEditor compilation covers this telemetry/control EA only; actual broker DEMO order-lifecycle testing remains outstanding. REAL execution remains locked.

## Historical replay alignment and limits

The offline replay now uses the same strict sweep → reclaim → continuation requirement as the worker and exits the entire position at one final TP or SL; it no longer models TP1/TP2/TP3 partial exits. It evaluates entries at the next M1 bar open and applies spread, adverse slippage and round-trip commission assumptions. It is still not a full production-equivalent replay: the 70% favorable-movement SL lock, M15/H1/H4 alignment, live news/calendar vetoes, independent gold-reference check, broker-specific fills and MT5 execution are not simulated. Do not interpret replay metrics as production performance until those gaps are modelled and validated against broker DEMO data.
