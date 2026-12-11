# Young Tiger FX — MT5 DEMO execution acceptance gate

Status: **NOT EXECUTION-READY**. This document is a release gate, not authorization to enable order submission.

## Non-negotiable safety boundary

- The terminal bridge remains DEMO-only. REAL account initialization and REAL order execution remain prohibited.
- The **website bridge EA** (`YoungTigerBridge.mq5`) is telemetry/control and protection-sidecar only; it does not submit new market entries. The separate **Tiger Scheme standalone EA** (`TigerSchemeAI.mq5`) contains native DEMO market-order and position-close code, but that separate path is not broker-accepted until its dedicated terminal tests pass.
- The shared strategy/evidence endpoint never places broker orders. It returns a short-lived decision and keeps `executionAuthorized: false` by default; only the explicit `MT5_DEMO_ORDER_EXECUTION_ENABLED=true` preview/server release switch may return `true`, after the separate shared market gate passes. The standalone EA then independently enforces DEMO account identity, license binding, fresh quotes/decision, broker stop rules, risk sizing and position limits before calling the MT5 trade API. Keep the switch unset outside an isolated DEMO test; it does not authorize REAL trading or website-bridge execution.
- The website bridge command protocol and SQL claim RPC expose START_BOT / STOP_BOT controls, not the standalone EA order lifecycle. Website bridge execution remains blocked pending the coordinated protocol below.
- Never treat a database row ID as an MT5 position/order ticket. Never infer broker execution from an HTTP response or terminal acknowledgement alone.
- MT5 DEMO close acknowledgements are not reported as closed unless the bridge returns VERIFIED reconciliation evidence bound to the exact account reference, DEMO mode, broker position ticket and numeric broker deal ID. Missing or mismatched evidence remains `RECONCILIATION_REQUIRED`.
- Unknown dispatch outcomes must be reconciled from broker evidence; never blindly retry an order or close.

## Required implementation — website bridge execution (separate from standalone EA)

1. **Versioned command envelope**
   - Add a new, explicitly versioned execution protocol shared by the server, durable command store, SQL claim/ack RPCs, EA parser, EA replay journal and tests.
   - Bind every command to the exact account UUID, owner-bound terminal binding, DEMO mode, broker login/server, expiry, unique command ID, idempotency key and bot magic number.
   - Strictly validate symbol, side, volume/step/min/max, quote freshness, SL/TP, stop/freeze distances, and the maximum 15-position limit.
   - Reject unknown fields, malformed numbers, stale commands, duplicate IDs/keys and cross-account replay.

2. **Market-entry lifecycle**
   - Route the durable execution ledger through a bridge command outbox to the paired terminal; do not add a disconnected executor.
   - Persist DISPATCHING before delivery. Treat timeouts, disconnects, partial fills and ambiguous responses as UNKNOWN until broker snapshots/deals reconcile them.
   - Verify deal/order/position IDs, symbol, side, magic, volume and VWAP against fresh broker evidence before marking an entry filled.
   - Enforce one final TP and one SL per trade; no partial TP1/TP2/TP3 behavior.

3. **Close and pending-order cancellation lifecycle**
   - Implement independent per-ticket close and cancellation commands with the same owner/account/DEMO binding and idempotency rules.
   - Require numeric broker tickets from a fresh snapshot; do not substitute database IDs.
   - Verify broker history and a fresh post-action snapshot before APPLIED. Partial close, rejection, requote, timeout or uncertain state remains unresolved.
   - An unresolved bot position or pending order blocks an account-wide liquidation batch; stop subsequent mutations after lease/fencing loss.

4. **Risk and concurrency gates**
   - Enforce max 15 concurrent bot-owned positions, fixed 0.25% per-entry risk budget, and a 2.0% total open stop-risk ceiling across bot positions and pending orders, measured against current equity.
   - The MT5 bridge snapshot must include broker-calculated `stopRiskAccountCurrency`/`stopRiskStatus` for every bot position and pending order using terminal `OrderCalcProfit`. Missing/invalid stop risk makes the snapshot incomplete and blocks new entries; never estimate risk from pip values in Node.
   - Include the planned buffered stop loss of the next entry in the 2.0% ceiling before returning an order intent.
   - Enforce daily loss stop at 20% of day-start balance and the portfolio peak giveback guard (after USD 20 peak, protect 80% of peak).
   - Use broker-confirmed Bid/Ask-side prices, quote age, volume step, tick size, stop/freeze levels and account-currency conversion. Fail closed when any input is incomplete.
   - Keep the independent 70%-favourable-movement stop-lock sidecar monotonic: tighten only, preserve TP, and never touch manual positions.
   - Stop Bot prevents new entries and cancels bot pending orders; existing bot positions remain protected until an explicit, separately confirmed close policy is implemented.

5. **Recovery and observability**
   - Persist command attempts, terminal event IDs, broker deal/order/position identifiers and evidence hashes.
   - Reconcile UNKNOWN and partial states without redispatching the same mutation.
   - Add metrics/alerts for stale snapshots, lease loss, rejected commands, unresolved broker identity, UNKNOWN executions and guard activation.

## Required automated tests

- Protocol round-trip and malformed/unknown-field rejection across Node and MQL5 fixtures.
- Cross-account, REAL-mode, expired-command, replay, duplicate-idempotency and duplicate-ticket rejection.
- Market-order partial-fill, full-fill, rejection, requote, disconnect-before-send, disconnect-after-send and unknown-outcome recovery.
- Per-position close and pending cancellation: success, partial, already-closed, wrong magic, wrong symbol, stale snapshot and broker-ticket mismatch.
- Lease expiry/fencing during every mutation boundary; no later mutation after lease loss.
- 15-position cap, 0.25% per-entry sizing, 2.0% portfolio open stop-risk cap across positions and pending orders, missing/unprotected stop evidence, stop/freeze constraints, daily-loss and portfolio giveback guard.
- End-to-end integration against a real MT5 DEMO terminal and broker account, including confirmation that trades appear in the user's MT5 terminal.

## Release sequence

1. Implement the entire server/SQL/EA protocol together on a feature branch.
2. Run Node tests, SQL migration tests, MetaEditor compile (0 errors/0 warnings), static checks and integration tests.
3. Install the reviewed EA on the user's paired MT5 DEMO terminal and complete the broker-side acceptance scenarios above.
4. Keep Start Bot disabled until all automated and terminal acceptance checks pass.
5. Obtain explicit user approval before any production merge/deploy. REAL stays locked and is not part of this DEMO release.

## Shared market-intelligence gate status (2026-12-06)

- The website MT5 bridge adapter now exposes `loadMarketRiskGate`; the website strategy passes its exact MT5 candidate and fresh broker quote into the shared `lib/mt5-market-risk-gate.js` evaluator.
- The standalone Tiger Scheme license-bound endpoint calls that same evaluator. Both paths require a fresh matching-direction gate decision, source timestamps, GDELT news clearance, BiQuote calendar clearance, and the independent XAUS reference for XAUUSD.
- The terminal candidate is counted as one source only. Independent evidence must be attested by trusted server-side adapters; client-supplied evidence is never counted as independent corroboration.
- Current provider coverage is still insufficient: GDELT/BiQuote return UNKNOWN when source completeness cannot be established. A signed HMAC independent-evidence feed contract is now implemented and can replace UNKNOWN only with three allowlisted independent sources plus fresh COMPLETE news/calendar attestations; it cannot override a known BLACKOUT. Its endpoint, token, HMAC secret and source allowlist are not configured yet, so the gate still returns WAIT/NO_TRADE for new entries on both paths. This is intentional; do not lower the source-count or category threshold to make the bots trade.
- This gate is separate from broker execution authorization. The website strategy and standalone EA still return or require `executionAuthorized: false` until their respective broker execution paths pass terminal DEMO acceptance.

## Standalone Tiger Scheme EA — separate acceptance path

1. Use the already-connected Exness DEMO account on server `ExnessKE-MT5Trial10` (USD 10,000, hedging). Confirm MT5 still identifies it as DEMO; do not create another account or change brokers for this acceptance run.
2. Open the intended instrument's chart and attach TigerSchemeAI. The EA reads the account login and exact server from the terminal and sends them with the license activation request. The license is bound to that first account; a different login/server requires a support transfer.
3. The EA only initializes on a USD-denominated, hedging-mode DEMO account. If initialization succeeds, the chart shows CONNECTED_READY_TO_START and two controls: START BOT and STOP BOT.
4. Press START BOT to enable new entries. The EA still requires fresh completed candles, a fresh shared-strategy decision, a passing independent market-risk gate, valid broker stops, available margin, and all portfolio limits before it submits an MT5 market order.
5. Verify actual trades in MT5's Trade tab and History. A trade is counted only after the EA reconciles the broker deal and live position; a server decision or HTTP acknowledgement is not a fill.
6. Press STOP BOT to stop new entries. Existing bot-owned positions continue to be protected and managed; STOP does not silently close them.

The controls do not bypass a missing license, disabled terminal trading, stale market data, or a blocked/unknown independent-evidence gate. No broker-connected FXPesa acceptance is claimed until a real DEMO order and its broker-side close have both been observed.

## Implementation checkpoint — 11 December 2026

The current source has advanced beyond older historical notes in this document. The following is the verified distinction for the current consolidated branch:

- `YoungTigerBridge.mq5` contains an opt-in DEMO command poller (`InpEnableDemoCommandControl`, disabled by default), a durable local replay ledger, and acknowledgement transport.
- The EA deliberately **rejects `START_BOT`** with a durable `REJECTED` result because the website bridge does not yet have an enabled strategy-driven broker order executor. It must not report RUNNING or imply that the bot has started.
- The EA can process `STOP_BOT`: it persists the stopped state, disables future bot entries, cancels and verifies bot-owned pending orders, and leaves existing bot positions open under their protective management. This is not an account-wide liquidation.
- The server claim path remains restricted to safe control commands. The Node protocol validator for market-entry/close/cancel/protection envelopes is validation groundwork only; those mutating command types are not exposed to the website bridge poller or executed by this EA.
- The standalone `TigerSchemeAI.mq5` is a separate licensed terminal product with its own order routines. Its existence does not complete the website bridge lifecycle and does not prove broker acceptance.
- A successful CI run or MetaEditor compile is source validation only. Website MT5 DEMO remains **NOT EXECUTION-READY** until the account-bound server/SQL/EA lifecycle passes real broker DEMO acceptance, including market entry, per-ticket close, cancellation, partial/ambiguous fill recovery, restart reconciliation and broker-calculated stop-risk verification.

This checkpoint supersedes any earlier sentence in this document that says the current EA has no command polling at all. It does not relax any execution or release gate.
