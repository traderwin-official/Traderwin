# Quantum Scalping: DEMO and REAL execution boundary

## Shared strategy
The same market-analysis engine is account-mode neutral: liquidity sweep, displacement/continuation, M1/M5 entry context and M15 directional context produce a candidate signal. It does not place orders.

## DEMO
- In this feature branch, the website's virtual/paper DEMO terminal and browser-only practice sandbox are retired from user-facing navigation. Trade DEMO routes to `/demo.html`, the broker-connected MT5 DEMO workspace. This change is not live until PR #71 is merged and deployed.
- The legacy paper ledger and historical records are retained for audit/reconciliation only. The legacy worker is blocked from opening new paper entries; there is no paper fallback from the broker-connected DEMO page.
- The MT5 bridge currently provides broker-reported account telemetry and quote/symbol validation. The durable Supabase command ledger can store signed, non-executable PREPARE envelopes, but there is no terminal claim/poll RPC, delivery-lease adapter, EA command polling/acknowledgement or broker order submission.
- Start Bot and Stop Bot remain disabled until secure terminal pairing, command transport, broker-side submission, protective SL/TP verification, ticket reconciliation and end-to-end MT5 DEMO acceptance are complete.
- Planned scalping ceiling: up to 15 independently managed positions, each with one full-position stop loss and one final take profit. This is a future execution limit, not a claim that broker scalping is currently active or tested.
- The legacy paper stop/target manager is not the broker execution path. TP1/TP2/TP3 partial exits are not part of the intended scalping design.

## REAL
REAL profile settings and subscription records already exist, and the database has a separate REAL execution authorization record and broker-connection mode. The MT5 code currently validates live symbol specifications, quotes, tick-value sizing and non-executable order intents. The MT5 terminal bridge and durable command ledger currently support telemetry / signed PREPARE only; they do not submit, modify or close broker orders. Deriv account discovery can identify a real account, but the scalping worker is not connected to a Deriv real-order transport.

This branch adds a server-only REAL readiness evaluator. It requires all of the following independently:
- selected REAL account mode and explicit server-side real-trading enablement / risk acknowledgement;
- an AUTHORIZED, unrevoked real-execution authorization with risk and broker verification timestamps;
- an exact connected and verified REAL broker account;
- an independent REAL strategy profile within 0.25% per-trade and 1% daily risk caps;
- an active REAL_TRADING subscription;
- an explicit, present, inactive REAL broker kill-switch record;
- a deployment-level REAL execution release switch and a complete broker adapter with submit, modify, close and reconciliation operations before dispatch can ever be enabled.

The REAL evaluator returns orderSubmissionEnabled=false even when every account precheck passes. No browser preference, DEMO session or caller-provided boolean can enable live execution.

## Release status
The strategy and market-analysis path are under development; broker-connected DEMO order execution is not complete. The REAL authorization and risk gate is implemented in the shared feature branch, but a production-capable broker order transport, terminal submit/modify/close protocol, reconciliation and broker acceptance testing are still required before REAL scalping can be called complete. Keep the REAL release switch unset. Do not promote the broker-connected DEMO page or enable scalping until DEMO terminal acceptance passes.
