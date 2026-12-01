# Unified Broker Connectivity: DEMO and REAL

## Product requirement

Young Tiger FX must connect to the user's own broker account. The broker account is the execution venue and source of truth for orders, deals, balances and positions. The website must not substitute a simulated/paper ledger for broker execution when the user selects broker-connected scalping.

The same broker-connectivity architecture serves both account modes:

- DEMO: connect to the user's broker demo account (for example, an FxPro MT5 demo account), place actual demo orders, and synchronize those positions so they are visible in the user's MT5 terminal/mobile app.
- REAL: connect to the user's real broker account using the same adapter contract, but keep order submission disabled behind independent authorization, explicit live consent, and production release gates until DEMO has passed end-to-end testing and the owner approves activation.

DEMO and REAL must never share account credentials, sessions, order queues, position identifiers or execution permissions.

## MT5 execution architecture

A generic Linux web worker or Vercel function is not an MT5 terminal. The MT5 adapter must communicate with an authenticated MT5 execution endpoint that is actually attached to the user's logged-in MT5 terminal. Supported implementation routes are:

1. A user-installed MT5 Expert Advisor (EA) that maintains an authenticated outbound HTTPS/WebSocket connection to the Young Tiger execution gateway; or
2. A dedicated supported Windows host/VPS running the official MT5 terminal and a local execution bridge.

Do not claim that a broker account is connected merely because a login form accepted a server/account number. Connection status requires a terminal heartbeat and broker-reported account identity/mode. The bridge must verify that the terminal is logged into the expected broker server and account, and that the broker reports DEMO or REAL as expected.

The user can then monitor the same broker-side trades in their normal MT5 terminal/mobile app. Orders must be sent by the terminal/EA or the supported terminal-side bridge, not by a public quote feed or a paper-trading adapter.

## Secure account onboarding

- Collect broker, platform, exact broker server, account login and password only through an authenticated, TLS-protected in-product connection flow. Never request passwords in ChatGPT.
- Do not return, log, trace, expose in browser responses, or store passwords in plaintext in application tables.
- Use a dedicated secret store with per-user/account access controls and rotation/revocation. If the available secret store cannot provide secure per-user isolation, do not persist credentials; block connection completion and document the missing prerequisite.
- Prefer an EA-initiated outbound connection so users do not need to expose inbound ports on their computer.
- Bind each connection to the authenticated user, broker server, platform, account reference, account mode and terminal instance.
- Re-authenticate and re-verify account identity after reconnects, server changes, terminal restarts and credential rotation.

## Shared broker adapter contract

A broker adapter must expose equivalent, tested operations:

- connect: create a pending connection; never infer connected state from form submission.
- getConnectionStatus: return terminal heartbeat, broker identity, account mode, server, platform and last synchronization time.
- loadSnapshot: return broker-sourced balance/equity, open positions, orders and recent deals with timestamps and currency metadata.
- submitOrder: submit a broker-side market/pending order with client idempotency key and validated risk envelope.
- modifyProtection: set/modify stop loss and final take profit at the broker.
- closePosition: close a specific broker ticket/volume with idempotency and confirmation.
- disconnect: stop new automation, revoke the terminal session token and preserve broker-side positions.
- health: report terminal heartbeat, broker connectivity and execution capability.

Every order response must include the broker ticket/order/deal identifiers and broker-confirmed status. A request acknowledgement is not proof of a fill. Reconcile asynchronous fills, partial fills, rejections and disconnects against broker state.

## Scalping UX

The scalping workspace should be focused and minimal:

1. Connect broker DEMO or REAL account through the account connection area.
2. Show verified broker name/server, masked account reference, account mode and connection status.
3. Show only Start Bot and Stop Bot as scalping automation controls.
4. Show read-only broker-synchronized open positions, closed deals, P&L and last sync time.

No manual scalping-entry form and no TP1/TP2/TP3 partial-target controls. Scalping positions use one final target and one stop loss; each position is managed independently. Support the configured maximum of 15 concurrent positions only where the broker's symbol, volume and margin rules permit.

## Safety and mode isolation

- Default state is disconnected and bot stopped.
- Start Bot requires fresh terminal heartbeat, verified broker/account identity, fresh quotes, approved symbol, valid broker contract metadata, available margin and passing risk checks.
- A DEMO bot can only submit orders to a broker-confirmed DEMO account.
- A REAL bot requires a separate REAL authorization record, explicit live authorization from the account owner, server-side feature gate, and an independently approved production release. No DEMO credential, token, queue or session can authorize REAL execution.
- If account mode cannot be proven, fail closed.
- Stop Bot stops new entries immediately. Existing positions remain protected at broker-side SL/TP and are monitored; the bot does not silently liquidate all positions. The UI must explain the shutdown policy and show outstanding positions.
- Emergency kill switch blocks new entries and permits only explicitly authorized protective actions.
- Use broker-side SL/TP wherever supported so protection survives a website, worker or network outage.
- Enforce per-trade, daily loss, total portfolio risk, max-position, spread, slippage, margin and stale-data limits server-side.
- Never lower signal-quality gates merely to force trades.

## Acceptance tests

### DEMO
- Connect an FxPro MT5 DEMO account (and at least one other MT5 demo server where available).
- Verify broker-reported server, account reference and DEMO mode from a live terminal heartbeat.
- Start the scalping bot and confirm a broker-side demo order is visible in MT5 terminal and mobile app.
- Confirm SL/one final TP are broker-side and the bot independently manages concurrent positions.
- Confirm fills, rejections, closures and P&L reconcile to broker tickets/deals.
- Stop Bot; confirm no new entries occur and existing positions retain protective orders and follow the documented shutdown policy.
- Disconnect terminal/network; confirm new entries halt and reconnect reconciles state without duplicate orders.
- Verify password/token never appears in logs, database plaintext, telemetry or browser responses.

### REAL (disabled until separately approved)
- Verify REAL account identity independently from DEMO.
- Prove all DEMO-to-REAL cross-mode attempts are rejected.
- Verify authorization, explicit consent, kill switch, risk limits, audit trail and production release gates.
- Do not enable REAL order submission until DEMO acceptance tests are complete and the project owner explicitly approves it.

## Current implementation boundary

The existing lib/mt5-bridge-adapter.js is a read-only portfolio adapter with a guarded DEMO close operation. It requires a separately hosted terminal bridge and does not implement credential onboarding, broker-side order submission, or complete terminal/EA protocol. The shared broker contract currently validates portfolio snapshots for DEMO and REAL, but that does not mean either mode has a working order execution adapter.

Therefore, until the terminal-side execution service, secure credential/session lifecycle, broker order methods and end-to-end MT5 tests exist, the UI must report Not connected / Execution unavailable and must not advertise broker-connected trading as ready.
