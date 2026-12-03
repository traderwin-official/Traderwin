# Young Tiger FX scalping entry-quality gate

## Purpose

The scalping signal engine may identify a candidate, but a fast breakout by itself is not sufficient for the worker's entry path. The worker now opts into a stricter liquidity-sweep continuation confirmation. This is a selective filter intended to reduce entries into obvious stop runs; it is not a prediction or a guarantee of profitability.

## Required sequence for a candidate

1. Build structure only from the newest contiguous completed M1 candles. Missing minutes, malformed candles and session gaps are not interpolated.
2. Identify a confirmed two-sided swing pivot. A bullish sweep must trade below the latest confirmed swing low and close back above that level. A bearish sweep must trade above the latest confirmed swing high and close back below it.
3. Wait for continuation after the completed sweep candle. A BUY candidate requires a fresh verified Ask above that candle's high plus a half-spread buffer. A SELL candidate requires a fresh verified Bid below that candle's low minus the same buffer.
4. Continue to require the existing momentum, M5 trend, M15/H1/H4 alignment (when supplied), spread, quote freshness, market-structure conflict, news/calendar and gold-reference gates.
5. Revalidate account, broker quote, position cap, risk, margin and protective SL/TP at the execution boundary. A signal is not execution authorization.

## Broker-native MT5 quote contract

The generic signal analyser accepts an MT5 quote only when it is explicitly marked as MT5 DEMO data and carries a valid paired account reference, positive decimal login, broker-server identity, matching instrument, fresh timestamp and executable Bid/Ask. It does not require or infer a Deriv provider symbol for MT5. REAL mode, missing account identity, malformed server labels, crossed quotes and stale timestamps fail closed. BUY analysis uses Ask and SELL analysis uses Bid.

This is an input-contract change only. It does not authenticate a terminal on its own, create an account binding, submit an order, or make a signal execution authorization. The EA/server pairing layer must supply the exact owner-bound account identity and fresh terminal quote; the eventual execution boundary must independently revalidate it.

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

The current scalping worker still reports DEMO_PAPER_ONLY_NO_BROKER_ORDERS and uses the Deriv public quote/paper adapter. The MT5 quote contract added here makes the pure strategy analyser compatible with a verified paired-account DEMO tick, but it does not connect the website scalper to an MT5 account or authorize actual MT5 orders. The MT5 EA polls, parses and journals DEMO START_BOT/STOP_BOT commands; START is rejected, while STOP disables the desired-state latch and cancels bot-magic pending orders. The EA also has a broker-side SL-only protection manager for existing bot-owned positions. It still has no scalping market-order submission or complete position/deal reconciliation and recovery. Actual broker DEMO order-lifecycle testing remains outstanding. REAL execution remains locked.

## Historical replay alignment and limits

The offline replay now uses the same strict sweep → reclaim → continuation requirement as the worker and exits the entire position at one final TP or SL; it no longer models TP1/TP2/TP3 partial exits. It evaluates entries at the next M1 bar open and applies spread, adverse slippage and round-trip commission assumptions. It is still not a full production-equivalent replay: the 70% favorable-movement SL lock, M15/H1/H4 alignment, live news/calendar vetoes, independent gold-reference check, broker-specific fills and MT5 execution are not simulated. Do not interpret replay metrics as production performance until those gaps are modelled and validated against broker DEMO data.
