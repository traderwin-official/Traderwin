# Quantum Scalping: DEMO and REAL execution boundary

## Shared strategy
The same market-analysis engine is account-mode neutral: liquidity sweep, displacement/continuation, M1/M5 entry context and M15 directional context produce a candidate signal. It does not place orders.

## DEMO
- Uses the isolated DEMO paper ledger and the Railway DEMO worker.
- Opens virtual positions only; no broker order API is called.
- Up to 15 independent positions, maximum 0.25% risk per position and 1% daily/aggregate portfolio risk.
- Existing stop/target manager closes the whole scalping position; legacy TP1/TP2 fields are non-executable compatibility markers.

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
The strategy and DEMO paper path are implemented. The REAL authorization and risk gate is implemented in this branch, but a production-capable broker order transport, terminal submit/modify/close protocol, reconciliation, and broker acceptance testing are still required before REAL scalping can be called complete. Keep the REAL release switch unset and do not promote this branch to production.
