# Young Tiger FX — Unified MT5 DEMO Scalping Execution Pipeline

Status: engineering scope and release gates. This document does not enable broker execution.
Target branch: `feature/mt5-demo-scalping-execution-pipeline-20261205`
Production: unchanged. REAL trading: locked.

## Product contract

Build one integrated scalping unit inside Young Tiger FX. The user connects a paired MT5 DEMO account, enters a lot size, and sees only **Start Bot** and **Stop Bot**. After Start, the service continuously evaluates the market, opens and manages its own broker-side DEMO positions, and closes them automatically. The MT5 terminal/account is the source of truth: trades must be visible there. Website-only paper trades do not satisfy this contract.

The bot must never claim to predict a candle with certainty. It may enter only on a fresh, evidence-backed liquidity-sweep-and-continuation setup. WAIT is the correct result when evidence is incomplete or weak.

## Required workstreams — one release, one coherent implementation

### 1. Account pairing, ownership and operating state
- Require an exact owner-bound MT5 DEMO terminal binding; verify broker login, server, company, account reference and DEMO mode on every authenticated heartbeat.
- Reject REAL accounts, stale/future heartbeats, revoked bindings, identity drift, disconnected terminal/broker, stale market data and stale portfolio snapshots.
- Keep service credentials server-side; browser clients cannot create bindings, queue commands, or mutate execution state.
- Keep the account-scoped runner lease and fencing token. No decision or mutation may proceed after lease loss; renew before any side effect and release safely.
- START must mean the bot is actually running and able to evaluate; never report RUNNING merely because a command was received.
- STOP prevents new entries, cancels bot-owned pending orders, and leaves broker-side protective management active for already-open bot positions.

### 2. Market intelligence and entry quality
- Consume fresh MT5 ticks and candles with source, account, symbol and timestamp identity.
- Validate M1/M5 execution context plus M15/H1/H4 directional context; reject missing, stale, malformed, out-of-order or mismatched candles/ticks.
- Implement strict liquidity-sweep then continuation confirmation, including sweep reference, reclaim/acceptance, displacement/structure confirmation, spread and volatility filters.
- Do not enter on a lone indicator, a predicted candle, an unconfirmed sweep, or an excessive spread/slippage condition.
- Produce a structured decision: BUY, SELL or WAIT; reason codes; evidence timestamps; entry reference; SL/TP; risk/reward; confidence/calibration fields where supported.
- Require minimum risk/reward 1.5 and reject implausible levels; never fabricate missing evidence.
- Add deterministic replay/backtest fixtures and out-of-sample evaluation for false positives, missed moves, latency and adverse selection before enabling live DEMO trial.

### 3. Broker-native order preparation and execution
- Complete a versioned MT5 terminal command protocol shared by bridge, server parser, MQL5 EA, SQL claim/acknowledgement state machine and replay journal.
- Support only the needed DEMO operations after end-to-end implementation: PLACE_MARKET_ORDER, CLOSE_POSITION, CANCEL_ORDER and MODIFY_PROTECTION. Do not make them claimable until the EA safely parses and executes each operation.
- Validate symbol availability, trade permissions, tick size/value, digits, volume min/max/step, contract size, margin, filling mode, stop/freeze levels and market session before dispatch.
- Compute volume from the selected lot size and risk budget; reject rather than silently round into an unsafe size. Confirm one SL and one TP on every new position.
- Persist immutable request ID, idempotency key, account scope, symbol, side, volume and protection levels before dispatch.
- Bind every command to the exact account, user, DEMO mode, bot magic number and position/order identity.
- Use a durable terminal replay journal and stable command identity. A timeout or uncertain result becomes UNKNOWN and must be reconciled; never blindly resend a market order.
- Distinguish RECEIVED, ACCEPTED/SUBMITTED, PARTIALLY_FILLED, FILLED, REJECTED and UNKNOWN. A terminal ACK is not proof of a broker fill.
- Support partial fills cumulatively, preserving all deal tickets and immutable final evidence; handle requotes, price changes, no money, market closed, invalid stops, invalid volume, unsupported filling mode and broker disconnects.
- Handle netting and hedging account semantics explicitly; never confuse position ticket, order ticket and position identifier.

### 4. Durable ledger, reconciliation and recovery
- Connect the existing broker execution ledger to the command outbox and terminal transport with transactional ordering: durable intent first, then dispatch.
- Enforce unique request/idempotency keys and payload hashes. Same key/same payload returns prior state; same key/different payload is a conflict.
- Reconcile fresh authenticated broker snapshots and history/deal evidence against exact account, symbol, side, magic, order, position, volume, VWAP and timestamps.
- Persist cumulative partial-fill volume/value and deal identifiers without regression or loss of prior evidence.
- On UNKNOWN, timeout, process crash or terminal restart, reconcile broker state before any further mutation. Never create a second position to recover an ambiguous first order.
- Add restart recovery for open bot positions, pending bot orders, queued commands, expired leases, orphaned requests and stale protection state.
- Keep append-only, auditable execution events and safe operational error codes; do not log credentials or secrets.

### 5. Automated position lifecycle and profit exits
- Manage each bot-owned position independently and continuously using fresh broker state.
- Each position has one initial SL and one TP; no TP1/TP2/TP3 or partial-profit ladder.
- Implement the agreed 70% favourable-movement stop-lock as a monotonic ratchet: calculate from the verified entry-to-target path, tighten only, never loosen, preserve TP, and respect correct Bid/Ask side plus broker stop/freeze levels.
- Define and test fast-exit criteria for seconds-scale scalps without guaranteeing a seconds-long holding time. Close on target, protective stop, invalidated setup, time/latency limit or portfolio guard as appropriate.
- Confirm every modification/close/cancel against broker state and history; terminal echo alone is insufficient.
- Close only positions with exact bot magic and verified owner/account identity. Never modify or close manual trades.
- If broker protection cannot be confirmed, halt new entries and raise a visible fault while preserving any already-confirmed server/terminal protection.

### 6. Portfolio, daily-loss and emergency protection
- Maximum 15 concurrent bot-owned positions/orders, counted account-wide and enforced atomically to prevent concurrent cycles exceeding the cap.
- Apply a fixed 0.25% maximum risk budget per automated scalping trade, calculated against verified DEMO balance using broker tick value, and aggregate exposure/margin checks before every entry. This is the scalping strategy's own hard cap; it does not inherit or overwrite the separate 0.50% setting previously used by the website's general/manual DEMO simulator. The scalping screen exposes no manual risk or lot-size controls.
- Daily-loss baseline is the verified start-of-broker-day balance. Halt and liquidate bot-owned positions when equity reaches 20% below that baseline.
- When bot floating profit first reaches USD 20 peak, protect 80% of that peak (USD 16 floor at the activation point); ratchet the protected floor upward as the peak grows and never lower it.
- Persist broker-day key, baseline and peak state with account identity. Reconstruct from complete broker history; fail closed if history is incomplete, too large, stale or inconsistent.
- Emergency kill switch, terminal/broker disconnect, market-feed loss, stale snapshot, margin danger and lease loss must block new entries. Existing broker-side SL/TP and the protection sidecar remain active.
- Guard liquidation must use the same durable close/reconcile path as ordinary exits, with retries only after state reconciliation.

### 7. User experience and controls
- The scalping shortcut opens the focused bot screen directly; remove duplicate dashboard sections and unnecessary scrolling.
- Keep controls minimal: lot size, connection/status summary, Start Bot and Stop Bot. Do not expose manual trade tickets, strategy menus or partial-exit controls in this screen.
- Show clear account mode (DEMO), connected broker/account identity, bot state, open bot positions, per-position P/L, entry/SL/TP, execution status, last analysis time and concise halt/error reason.
- Clearly distinguish bot-owned positions from manual positions; do not imply that website paper records are MT5 executions.
- Stop semantics are explicit: no new entries, bot pending orders cancelled, existing positions remain protected and can still close automatically.
- Show when the terminal is offline or broker evidence is stale; do not show a false green/active state.

### 8. Security, operational safety and observability
- DEMO-only invariant at UI, API, adapter, ledger, SQL, bridge and EA layers. No REAL fallback or environment-based bypass.
- Authenticated terminal protocol with per-account token hash, constant-time comparison, replay protection and bounded payloads.
- Strict allowlists for command types, payload schema, symbols, side, volume, tickets, magic number and state transitions.
- Rate limits, command expiry, heartbeat freshness, owner checks, lease fencing and audit trail.
- Metrics/logging for signal decisions, latency, spread, slippage, fills, partial fills, rejects, UNKNOWN states, close latency, guard activations, lease contention and recovery.
- Alert on unprotected positions, repeated execution uncertainty, broker disconnects and reconciliation mismatch.

## Mandatory test matrix

- Unit tests: signal confirmation and WAIT cases; stale/mismatched feeds; symbol precision; volume/stop/freeze validation; risk sizing; 70% ratchet; one SL/TP; fast exit; guard thresholds.
- Ledger tests: duplicate request, payload conflict, concurrent dispatch, partial-fill progression, replayed deal, regression, missing deal, timeout/UNKNOWN, immutable final evidence.
- Terminal protocol tests: valid/invalid command schemas, malformed/truncated messages, version mismatch, command replay, duplicate ACK, restart journal recovery, stale/expired command and account mismatch.
- Broker evidence tests: wrong account, wrong symbol/side/magic, wrong order/position IDs, reversal deals, duplicate tickets, incorrect VWAP/volume, partial close and remaining-volume mismatch.
- Concurrency tests: simultaneous workers, lease expiry during analysis, lease loss before dispatch, lease release failure, 15-position race and no 16th entry.
- Lifecycle tests: start, stop, pending cancellation, open-position protection, SL/TP, manual-position isolation, broker disconnect, terminal restart and reattachment.
- Guard tests: exactly 20% daily loss, beyond limit, broker-day rollover, USD 20 activation, 80% giveback floor, rising peak, missing/incomplete history and liquidation recovery.
- PostgreSQL integration tests for every new migration, constraints, RPC permissions, atomic claims, outbox/ledger ordering and evidence immutability.
- Compile the MQL5 EA with MetaEditor and test on supported terminal builds. If compiler/runtime is unavailable, mark it unverified; do not claim success.
- Run all Node tests, SQL integration suite, CI workflows, static/security checks and Vercel preview smoke tests. Production must not be used for test orders.

## DEMO acceptance gate — required before any REAL discussion

1. User pairs their own MT5 DEMO account and verifies the exact broker login/server.
2. Start Bot produces a broker-confirmed DEMO order visible in MT5, with one SL and one TP.
3. Up to 15 bot positions are opened only when independent qualified signals and risk limits permit; no 16th position.
4. Each position is independently protected, managed and closed; broker history confirms every fill and exit.
5. Stop Bot prevents new entries, cancels bot pending orders and leaves existing protection functioning.
6. Restart, timeout, duplicate message and disconnect drills do not create duplicate orders or orphan unprotected positions.
7. Daily-loss and peak-profit guards trigger correctly and their liquidation is broker-confirmed.
8. Manual positions remain untouched.
9. Collect a meaningful DEMO sample across market conditions; report win rate, expectancy, profit factor, drawdown, slippage, average hold time, rejected signals and execution failures. No performance guarantee.
10. User reviews the evidence and explicitly approves any future REAL-readiness assessment. This document grants no REAL permission.

## Release sequencing and non-goals

- Implement behind disabled-by-default feature gates; keep order command types unclaimable until the EA and server protocol are deployed and tested together.
- Deliver as one coherent PR with migrations, bridge, EA, server orchestration, UI, tests and rollback notes.
- Deploy previews only for engineering validation. Do not merge to production or enable REAL without the user's explicit approval.
- Keep the existing Vercel + Supabase hosting model. Railway is optional and only justified by measured latency/reliability needs.
- This unit is part of Young Tiger FX, not a separate prop-firm product. Prop-firm compatibility remains future broker-agnostic readiness, not a current execution target.

## Implementation log — 2026-12-05

- Added `lib/mt5-demo-command-protocol.js`: strict version-1 command-envelope and acknowledgement validators. It rejects unknown fields, non-DEMO scope, wrong account, unsupported operations, malformed IDs, expired/excessively long commands, unsafe volumes and invalid command-specific payloads.
- Added `test/mt5-demo-command-protocol.test.js`: positive market-command case plus negative schema/scope/expiry/volume cases and acknowledgement checks.
- These validators are not yet wired into the bridge or MQL5 EA. They do not enable execution. The existing bridge remains control-only and the SQL claim path must remain restricted until the server and EA implement the same versioned protocol and pass integration tests.
- CI and MetaEditor compilation for these latest commits have not yet been verified. Do not interpret the protocol validator tests as broker-execution readiness.

- Hardened the existing control-only MT5 queue consumer: it now requires UUID-shaped account references, validates idempotency keys and optional client-order IDs, and accepts only a minimal control payload with a bounded printable reason. It continues to allow only START_BOT/STOP_BOT rows; execution commands remain unclaimable.
- Added regression tests for malformed account scope, short idempotency keys, header-injection text and unexpected payload fields. These changes have been committed, but the repository's CI run has not yet been observed for this head; no test pass is claimed.

- Added a lease-fenced executor seam to the runner. For actionable entry/halt decisions, a trusted server-only callback can now run while the account lease remains held; the runner renews immediately before dispatch and after it returns, passes the fencing token only to that callback, preserves UNKNOWN results for reconciliation if the lease is lost after dispatch, and never sets executionAuthorized=true from a transport result.
- Added runner regression tests for pre-dispatch lease loss, post-dispatch lease loss, WAIT non-dispatch and executor execution under a held lease.
- This is an integration seam, not a completed executor: no production callback is wired yet, and the MT5 terminal bridge remains control-only.

- Added a coordinator that composes the account-fenced runner with the durable broker execution ledger. It builds stable signal-scoped idempotency keys for market entries and per-position close requests, validates owner/account/DEMO scope at the execution boundary, and preserves ledger UNKNOWN/SUBMITTED state without claiming reconciliation. It requires an approval-enforced MT5 terminal adapter; the currently released bridge does not yet provide one, so this coordinator is not enabled in production.
- Removed the manual lot-size gate from the strategy. MT5 DEMO scalping now asks the broker adapter to calculate volume from the exact broker tick-value specification and the existing 0.25% USD risk budget; optional explicit volume remains supported by the lower-level adapter for compatibility but is not supplied by the automated strategy.
- Fixed a SQL contract mismatch: the earlier applied-command migration allowed APPLIED but did not require proof that bot pending orders were cancelled, while the server already required that proof. The new migration tightens STOP_BOT APPLIED evidence, exact event replay identity, expiry checks and terminal-state immutability. PostgreSQL CI now applies the repair migration and checks its contract.
- Expanded the validation workflow's pull-request branch filter to include feature branches so this draft integration PR can receive the same CI checks.

- Simplified `demo.html` scalping panel to the two requested controls only: Start Bot and Stop Bot, plus connection/status text. Removed the manual lot-size input and its settings API calls; automatic broker-tick/tick-value sizing under the 0.25% risk cap is now the strategy path. Both controls remain disabled until the verified broker lifecycle is actually available.
- Added UI regression tests to prevent manual settings fields from reappearing and to preserve the fail-closed disabled state.

- Corrected a durable-ledger retry defect discovered during integration: request UUID and expiry metadata are now excluded from the economic-intent hash. A retry may use a fresh short-lived envelope while the stable idempotency key and order parameters remain identical; altered symbol/side/volume/SL/TP still conflicts. Reconciliation now compares the same stable intent identity, so a restart/retry can reconcile the original stored request without a false mismatch.
- Added regression tests for fresh-envelope idempotent retries and reconciliation using a retry envelope.

- The execution coordinator now converts ambiguous provider-dispatch failures into an explicit UNKNOWN ledger result with the stable idempotency key, allowing a later reconciliation cycle to inspect the original dispatch without creating a new order. It never reports the order as filled or authorized.

- Tightened lease fencing in the execution coordinator: it now renews the owner/account lease immediately before every market-entry or individual account-protection close mutation. If renewal fails, it skips that mutation and stops issuing subsequent closes. Regression tests cover lease loss before entry and midway through an account-wide close sequence.
- Latest PR validation for commit `d5a91fd720ff10b40f4e216bc76fcbcc79baf915`: Node unit tests, full `npm test`, serverless syntax, inline script checks, Start/Stop UI checks, worker image build, and disposable PostgreSQL migration checks all completed successfully. This is application/SQL CI only; it does not compile the MQL5 EA or prove broker execution.

- Extended lease fencing from per-mutation checks to a serialized heartbeat while a broker dispatch is in flight. The runner derives a renewal cadence from the lease's remaining lifetime, prevents overlapping renewal RPCs, and stops issuing further mutations after any renewal failure. A regression test holds a broker dispatch open across a heartbeat interval and verifies the lease is renewed before completion.
- CI for commit `1c975e9135e3986059042c1055db0620cafb3326` completed successfully: all Node tests, serverless syntax checks, inline-script checks, Start/Stop UI regression tests, worker image build, and PostgreSQL migration integration checks passed.


## Risk-setting reconciliation — 2026-12-06

- Automated MT5 scalping: fixed maximum 0.25% risk per trade. This is the stricter automated execution cap and is calculated from verified broker tick-value/tick-size data; the user cannot raise it from the scalping screen.
- Legacy website DEMO/manual configuration: 0.50% remains a separate setting for the general/manual paper-trading workflow. It is not read by, and cannot override, the MT5 automated scalping risk calculator.
- No risk setting has been silently changed in the user's account. The MT5 scalping UI displays the fixed 0.25% policy in its risk summary and offers only Start Bot / Stop Bot controls.
