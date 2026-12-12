# MT5 execution readiness contract

## Primary broker target

MetaTrader 5 is the primary broker execution target for Young Tiger FX. The MT5 path is a separately hosted, authenticated service running beside a broker-authorized MT5 terminal. The website, Vercel functions and strategy worker must not attempt to import the desktop terminal or store a user's MT5 master password.

The bridge must report the broker's exact symbol name. Do not assume that `XAUUSD`, `XAUUSD.a`, `XAUUSDm` or another suffix are interchangeable. Symbol mapping is explicit and account-specific.

## Reconciliation telemetry added

The DEMO terminal snapshot now includes bounded inventories of:
- Open positions (including magic number and broker ticket)
- Pending broker orders (ticket, type, remaining/initial volume, entry, SL/TP, magic and setup timestamp)
- Recent deal history (deal/order/position identifiers, side/entry classification, volume, price, P/L, commission, swap, magic and broker timestamp)

The bridge validates unique identifiers, bounded counts, numeric fields and future timestamps, then labels pending orders and deals as BOT or MANUAL using the configured magic number. These are read-only observations used to support restart/timeout reconciliation. They do not authorize order submission or make the current EA executable.

## Current repository boundary

- `lib/mt5-bridge-adapter.js` is a server-only HTTPS client for portfolio snapshots and guarded close requests.
- `lib/mt5-execution-guard.js` validates MT5 symbol rules, fresh bid/ask quotes, volume step rounding, spread and protective-stop distance, and builds a non-executable market-order intent.
- The intent deliberately includes `executionAuthorized: false` and `requiresBrokerRevalidation: true`. It is a validated request proposal, not a broker order.
- The MT5 terminal host, bridge endpoints, account verification, server credentials and end-to-end DEMO order lifecycle are not provisioned or verified by these repository modules.

## Required bridge API before any DEMO order can be sent

All endpoints must use TLS, authenticated requests, account-scoped authorization, rate limits, replay protection and structured audit logs. Responses must include a request/correlation ID and server timestamp.

### 1. Terminal and account health

`GET /v1/health`

Return terminal process status, terminal connection state, broker trade-server connection state, account login/reference, broker server, account currency, account mode, heartbeat timestamp and kill-switch state. The bridge must not expose passwords, access tokens or terminal data directories.

`GET /v1/accounts/{accountRef}`

Return the authenticated account identity and mode, broker/server identity, account currency, balance, equity, free margin, margin level, leverage, trade permissions and verification timestamp. A requested account must be matched against the terminal's currently logged-in account; a caller-supplied account reference alone is never proof of identity.

### 2. Symbol specification and live quote

`GET /v1/accounts/{accountRef}/symbols/{symbol}/specification`

Return the exact broker symbol, digits, point, trade tick size/value, contract size, base/profit/margin currencies, volume minimum/maximum/step, stop level, freeze level and trade mode. Unknown or unsupported fields must block entry rather than be guessed.

`GET /v1/accounts/{accountRef}/symbols/{symbol}/quote`

Return exact symbol, bid, ask, quote timestamp, trade permission and source. The server validates timestamp freshness and spread. A stale, future-dated, crossed, mismatched or non-tradeable quote blocks entry.

### 3. Order lifecycle

`POST /v1/accounts/{accountRef}/orders`

The bridge must re-read account identity, symbol specification and quote immediately before submission. Validate side, order type, exact symbol, normalized volume, price deviation, margin sufficiency, SL and TP against current broker stop/freeze rules, exposure limits and kill-switch state. The request requires an idempotency key and a stable client order ID. The response distinguishes request accepted, order placed, partially filled, filled, rejected and unknown; acceptance is not a fill.

`GET /v1/accounts/{accountRef}/orders/{clientOrderId}`

Return authoritative broker order/deal identifiers, state, requested and filled volume, average fill price, rejection reason and timestamps. The worker reconciles after timeout or restart before retrying.

`GET /v1/accounts/{accountRef}/positions`

Return every open position with ticket, symbol, side, volume, entry, current bid/ask, SL, TP, profit in account currency, verified USD conversion status, magic number, client order ID and BOT/MANUAL ownership classification. Position identity must be scoped to the verified account.

`POST /v1/accounts/{accountRef}/positions/{ticket}/modify-protection`

Require idempotency, expected current SL/TP, desired SL/TP and a fresh quote. The bridge verifies the position still exists and belongs to the requested account, then confirms the broker's accepted protection values. Stops may be tightened but never silently loosened.

`POST /v1/accounts/{accountRef}/positions/{ticket}/close`

Require idempotency, account and mode revalidation, expected symbol/side/volume/source, and a fresh broker position snapshot. Report a close only after the trade server confirms the resulting deal and remaining volume.

## MT5 scalping execution rules

- Use the broker's own quote and exact symbol specification for execution. Independent XAUS/Standard Bullion prices remain reference-integrity checks only; they are not executable prices.
- Use the ask for BUY entry and bid for SELL entry. Evaluate spread in broker points and ticks, not generic pips.
- Normalize volume downward to the broker's volume step. Never round up and increase risk. Reject below-minimum and above-maximum volumes.
- Recalculate monetary risk using the broker's tick size and tick value (per lot, in the terminal account currency). The current risk-sized preflight is USD-account-only, rounds volume down to the broker step, and applies a configurable 0–50% risk buffer (10% default). Non-USD accounts are blocked until a timestamped, independently verified conversion path exists. This is a conservative estimate, not a guarantee against slippage, gaps, commission or execution loss.
- Attach one full-position SL and one final TP to each scalping position. Do not use TP1/TP2/TP3 partial exits for the scalping strategy.
- Every position is tracked and reconciled independently. A batch request may create up to the configured 15 DEMO positions only after each child order passes account, margin, spread, price, risk and position-cap checks. A batch is not permission to exceed broker/account limits.
- A timeout is an UNKNOWN order state, not a rejection. Reconcile by idempotency/client order ID before any retry.
- If the terminal, broker heartbeat, quote, account identity, margin snapshot or kill-switch state is stale/unknown, block new entries. Existing broker-side SL/TP is the primary protection during a bridge outage.
- MANUAL positions are monitoring-only unless the account owner separately grants close-management permission for that account. Monitoring permission is not close permission.
- DEMO and REAL credentials, positions, balances, authorizations and ledgers must remain isolated.

## Release gates

1. Provision a secured MT5 terminal host and bridge without enabling live trading.
2. Verify the exact broker/server/account identity using a DEMO account.
3. Verify symbol specification and live quote parity against the terminal.
4. Run DEMO order lifecycle tests: place, fill, reject, partial fill, cancel, modify SL/TP, close, timeout reconciliation, restart recovery and duplicate submission.
5. Validate margin, tick value, volume step, stop/freeze levels, slippage and USD conversion for each supported symbol and broker.
6. Exercise bridge loss, stale heartbeat, market closure, kill switch, broker rejection and rate-limit scenarios.
7. Only after the above pass may separately approved DEMO order submission be enabled. REAL execution requires its own subscription, broker verification, risk acknowledgement and explicit per-account live authorization; DEMO approval never grants REAL permission.


## Terminal telemetry implementation (no execution)

The repository now includes:

- `mt5/Experts/YoungTigerBridge.mq5`: a MetaTrader 5 Expert Advisor that reports terminal/account heartbeat, account metrics, open positions and configured symbol specifications/quotes.
- `services/mt5-bridge/server.js`: a small authenticated Node.js receiver and read-only API.
- `services/mt5-bridge/Dockerfile`: a minimal Node 22 container for a separately hosted bridge.
- `test/mt5-bridge-service.test.js`: HTTP integration tests for authentication, account identity, DEMO-only telemetry, stale-data gating and the absence of an order-entry endpoint.
- The telemetry receiver rejects future/stale timestamps, out-of-order heartbeat or snapshot updates, duplicate position tickets/symbol specifications, oversized collections, and heartbeat payloads that omit an explicit boolean emergency-stop state. `killSwitchActive` is reported from the EA's terminal-side input and is not inferred from `botEnabled`.

The terminal EA remains entry-execution-disabled: it does not submit market entries or close positions. It does use broker trade requests for narrowly scoped pending-order cancellation on STOP and ticket-verified protective SL tightening on existing bot-owned positions. Those management actions do not authorize new entries. The bridge exposes the latest explicit terminal-reported emergency-stop state; neither `killSwitchActive: false` nor a fresh heartbeat authorizes trading. The legacy bridge API still has no market-order submission route.

### Required bridge environment

Set these secrets only on the bridge host; do not commit them:

- `MT5_BRIDGE_API_TOKEN`: unique random bearer token with at least 24 characters.
- `MT5_EXPECTED_ACCOUNT_REF`: internal account reference.
- `MT5_EXPECTED_LOGIN`: exact numeric MT5 DEMO login. The bridge checks this against the EA heartbeat and every snapshot.
- `MT5_EXPECTED_SERVER`: exact MT5 broker server name shown in the terminal; mismatches are rejected.
- `MT5_BOT_MAGIC_NUMBER`: magic number reserved for Young Tiger bot trades (default `62026001`).
- `PORT`: service port (default `8080`).

The service keeps the latest heartbeat and snapshot in memory. A restart safely returns the bridge to unavailable until the EA sends fresh telemetry. This is not a durable order ledger and must not be used as the sole record of positions.

### Website DEMO pairing and connection status

- The pairing API independently rejects `accountMode: REAL` with HTTP 403 before querying or mutating terminal bindings. The browser's DEMO-only form is not the security boundary; the server enforces it. No REAL terminal token can be issued through this flow.
- `/mt5-connect.html` is the authenticated, DEMO-only account-pairing screen. It asks for the numeric MT5 login and exact broker server; it never asks for a broker password.
- `POST /api/mt5/pairing` issues a one-time terminal bearer token only when the multi-tenant bridge feature gate and an HTTPS bridge origin are configured. Supabase stores only the token hash. The token is not written to browser storage.
- `GET /api/mt5/status` is an owner-scoped, read-only status endpoint. It returns only the signed-in user's DEMO bindings, suppresses token hashes, and treats heartbeats older than five seconds, future-dated heartbeats, missing heartbeats and revoked bindings as not connected.
- `/demo.html` polls that status endpoint and displays the terminal's latest connection state. The page exposes only Start Bot and Stop Bot controls; both remain disabled because the EA is still telemetry-only and no verified broker order lifecycle is available.
- A pairing record is not proof that a terminal is connected. A fresh heartbeat is not proof that order execution is safe. Neither state grants permission to submit broker orders or unlock REAL execution.
- If the bridge environment is not configured, pairing returns a service-unavailable response before creating a binding. Do not enable the pairing feature gate or set a bridge URL until the deployed service, TLS, terminal host, database migration and account-scoped authentication have been verified together.

### Installing the EA on an MT5 DEMO terminal

1. Open MetaTrader 5 and sign in to the intended DEMO account.
2. In MetaEditor, open `mt5/Experts/YoungTigerBridge.mq5`, compile it, and attach the resulting EA to one chart.
3. In MT5, open **Tools → Options → Expert Advisors** and add the bridge's exact HTTPS origin to the WebRequest allowlist.
4. Set `InpBridgeBaseUrl` to the HTTPS bridge origin without a trailing slash, `InpBridgeToken` to the bridge bearer token, and `InpAccountRef` to the configured internal account reference.
5. Set `InpSymbolsCSV` to exact broker symbol names, including suffixes (for example `XAUUSD.a` rather than assuming `XAUUSD`).
6. Set `InpBotMagicNumber` to the same value as `MT5_BOT_MAGIC_NUMBER`. Positions with other magic numbers are classified as MANUAL; classification is a hint and must be reconciled against the platform's own order records.
7. Confirm the MT5 Experts log reports the telemetry bridge initialized, then inspect the authenticated bridge health and portfolio endpoints.

Do not paste the bearer token into chat, GitHub, screenshots or a public repository. Use a unique token for this one DEMO account and rotate it if exposed.

### Current limitations

- The legacy telemetry receiver is single-account and in-memory. A separate multi-tenant bridge/command-queue path exists, but the EA has not yet been wired to poll or execute its commands. Neither path is an execution-ready broker lifecycle.
- The current adapter requires verified USD P&L. Accounts denominated in another currency are deliberately rejected until a timestamped, independently verified account-currency-to-USD conversion path is implemented.
- The EA's source classification uses a configured magic number; manual trade management remains disabled.
- The EA uses MT5's WebRequest allowlist and requires an HTTPS endpoint reachable from the terminal.
- The MQL5 source has not yet been compiled in MetaEditor or exercised against a real broker DEMO terminal in this environment.
- The service exposes no order, modify-protection or close endpoints. No trading action can be initiated through this bridge.

### Next release gates

1. Deploy this telemetry-only bridge to an approved, secured host after cost/trial status is confirmed.
2. Install the EA on the user's MT5 DEMO terminal and verify exact login, broker server, symbol names, bid/ask timestamps and account metrics.
3. Test restart, terminal disconnect, stale quote, wrong login, wrong account reference, and non-USD account fail-closed behavior.
4. Only after telemetry is verified, design and separately review a DEMO order-command protocol with idempotent order state and broker-side SL/TP. Do not add that protocol by simply exposing an order route on this telemetry service.

## Non-goals

This contract does not create an MT5 terminal, establish broker permission, certify strategy profitability, or authorize live trading. Do not claim the MT5 bot is connected or ready until a real broker DEMO terminal and the full order lifecycle have been tested.


## Order lifecycle guard (non-executing)

The repository also contains `lib/mt5-order-lifecycle.js`, a pure DEMO-only state machine for the order protocol design. It accepts only a validated, explicitly non-executable MT5 market intent and records a stable client order ID plus idempotency key.

- A command starts in `PREPARED`; the submission-start event may occur only once.
- A transport timeout becomes `UNKNOWN`. It is never treated as rejection and must be reconciled by the same client order ID before any state change or retry decision.
- Broker acceptance is not a fill. Partial fills are monotonic and bounded by requested volume; `FILLED` requires the complete requested volume and a broker average fill price.
- Rejection requires a broker reason. Terminal states cannot be rewritten; duplicate acknowledgements are harmless.
- Recovery policy is `SUBMIT_ONCE` only for a never-submitted `PREPARED` record, `RECONCILE_BY_CLIENT_ORDER_ID` for every nonterminal submitted state, and `NO_ACTION` for terminal states.
- Lifecycle evidence timestamps must be monotonic; a late or out-of-order event is rejected. Once a broker order ID is recorded, reconciliation cannot silently replace it. Broker deal-ID collections returned by transitions are immutable.

This module is deliberately not connected to an order endpoint, durable ledger or terminal command poller. It does not send, retry, cancel, modify or close orders. The MT5 bridge remains telemetry-only and its kill switch remains active. A durable, account-scoped ledger and a separately reviewed terminal command protocol are still required before any DEMO order execution can be enabled.


### Broker tick-value risk sizing (preflight only)

`calculateMt5RiskSizedVolume` and `buildMt5RiskSizedMarketOrderIntent` use the exact MT5 terminal tick size and loss-side tick value (`SYMBOL_TRADE_TICK_VALUE_LOSS`), entry quote and stop distance to size volume against a hard USD risk budget. The generic/profit tick value is not substituted for loss-side value. Volume is rounded down, never up. The default 10% buffer reserves headroom for costs and execution variation; it does not guarantee the final loss cannot exceed the budget. The adapter exposes this through `prepareMarketOrder` when a `riskBudgetAccountCurrency` is supplied. This remains a non-executable preflight: no order is sent and the intent remains `executionAuthorized: false`.

### Shared DEMO + REAL engineering track

DEMO and REAL are being built against one shared MT5 protocol and lifecycle so REAL does not require a second implementation after DEMO acceptance. The shared account-mode policy is in lib/mt5-account-mode-policy.js and the account binding requires exact mode, account reference, numeric login and broker server. Both modes currently permit non-executable preparation only; broker submission, modification and close actions are blocked. The same lifecycle state machine now creates both DEMO and REAL preparation records; REAL records remain permanently blocked at PREPARED and cannot accept broker lifecycle events. This ensures DEMO acceptance exercises the shared implementation without creating a second REAL codebase. DEMO terminal acceptance remains the first release gate. REAL still requires its own explicit security review, isolated credentials/risk state and per-account authorization, but not a protocol or EA rewrite.


## DEMO and REAL account linking (shared read-only terminal protocol)

The MT5 telemetry bridge and EA now share one account-mode-aware protocol. The EA detects the broker-reported MT5 account trade mode directly from the logged-in terminal and reports either DEMO or REAL; it does not accept a browser-supplied mode as proof. The bridge is configured with the expected mode and rejects any heartbeat or snapshot that reports a different mode.

Configure one isolated bridge instance per connected MT5 terminal/account using:
- MT5_BRIDGE_API_TOKEN: a unique high-entropy secret for this terminal/account.
- MT5_EXPECTED_ACCOUNT_REF: the platform-generated opaque account reference.
- MT5_EXPECTED_LOGIN: the exact numeric login reported by MT5.
- MT5_EXPECTED_SERVER: the exact broker server string reported by MT5.
- MT5_EXPECTED_COMPANY: optional exact broker company check.
- MT5_EXPECTED_ACCOUNT_MODE: DEMO or REAL (defaults to DEMO; must be explicit for REAL).

A user logs into the broker account inside their own MT5 terminal. The EA does not collect or transmit the broker master password. It sends account identity, terminal/broker connectivity, account mode, account metrics, quotes and positions to the authenticated bridge. Keep DEMO and REAL on separate bridge instances, tokens, account references, queues and risk state. Do not reuse the DEMO bridge token for a REAL terminal. Do not store MT5 passwords in the website, Supabase or ChatGPT.

The current bridge process holds one terminal/account snapshot in memory. It is therefore a single-account connection endpoint, not yet a multi-tenant broker connection service. Multiple accounts require separately configured bridge instances until durable per-account connection storage and routing are implemented.

### What this enables now

- Link and verify a broker MT5 DEMO account for read-only account/position monitoring.
- Link and verify a broker MT5 REAL account for read-only account/position monitoring, with a distinct REAL mode binding.
- Display the broker-confirmed account mode, exact server/login binding, connection heartbeat, balance/equity and MT5 positions.
- Monitor the same broker positions in the user's MT5 terminal and MT5 mobile app.

### What this does not enable

- No broker order submission, modification or close is exposed by the telemetry bridge.
- The EA has no market-entry or position-close execution path. Its only trade-server requests in this phase are STOP-time removal of bot-magic pending orders and ticket-verified protective SL/TP updates for existing bot-owned positions; both require broker confirmation.
- The bridge health response reports orderSubmissionEnabled=false for both account modes.
- REAL scalping execution remains locked. A connected REAL account is not permission to trade it.
- DEMO scalping broker execution is not yet enabled; the next milestone is the signed command queue and terminal-side order lifecycle, followed by MetaEditor compilation and broker DEMO end-to-end acceptance.

Connection must be labelled as read-only until those execution milestones pass. Never display a successful broker-connected scalping state based only on a saved login/server form.


### Server-side application adapter configuration

The application can instantiate independent read-only adapters from server-side environment variables:
- DEMO: MT5_DEMO_BRIDGE_URL and MT5_DEMO_BRIDGE_API_TOKEN.
- REAL: MT5_REAL_BRIDGE_URL and MT5_REAL_BRIDGE_API_TOKEN.

Each pair must point to its own bridge instance and token. A partial pair is a configuration error. The legacy MT5_BRIDGE_URL and MT5_BRIDGE_API_TOKEN pair remains a DEMO-only fallback and never configures REAL. The REAL adapter supports portfolio monitoring only; market-order preparation and close requests remain DEMO-only.


## Planned product decision: broker-connected DEMO only

The product direction is to retire the website paper-trading DEMO and make a verified broker-connected MT5 DEMO the sole trading DEMO. The implementation for that navigation/API transition is tracked separately in draft PR #71 and has **not** been merged into `main`. Therefore, the currently deployed website still contains the legacy `#demoSimulator` paper-trading interface and its existing API routes. Do not describe the broker-connected DEMO page as live or direct members to a `/demo.html` page until that change is merged and deployed.

The intended PR #71 change routes Trade DEMO shortcuts to a broker-connected page, retires legacy paper-trading APIs with HTTP 410 responses, and blocks new paper entries while preserving historical records. That change is not part of the production release represented by this document's current telemetry deployment.

The historical paper ledger tables and records must be preserved for audit/history. The MT5 bridge/EA currently supports account telemetry only. Broker-side command polling, acknowledgement, order submission, protective SL/TP verification and ticket reconciliation still need implementation and MetaEditor plus broker DEMO end-to-end testing. DEMO order execution is not enabled; REAL remains telemetry-only and locked.


Lifecycle evidence is now bound to the exact account mode, account reference and client order ID. Broker events must identify a trusted broker or reconciliation source; events from another account/order are rejected before state changes.


## Durable DEMO terminal command outbox (schema foundation)

Migration `202612020001_mt5_demo_command_queue.sql` adds a server-owned terminal binding registry, a durable DEMO-only command outbox and an append-only terminal acknowledgement log.

- A command is bound by a composite foreign key to the exact account reference, user and account mode. The command table's CHECK constraint permits DEMO only; a REAL command cannot be inserted.
- Idempotency keys are unique per terminal account. Client order IDs are unique per account when present. Command payloads and terminal evidence have strict size limits.
- Every command expires within five minutes. Polling is permitted only while the terminal binding is marked CONNECTED and its server-recorded heartbeat is no older than five seconds.
- The claim RPC uses row locks with `SKIP LOCKED` so concurrent bridge polls do not claim the same QUEUED row twice. An unacknowledged DELIVERED command is returned again with the same stable ID; it is never re-enqueued as a new order.
- The acknowledgement RPC is service-role-only, account-scoped, deduplicates terminal event IDs, and refuses to rewrite terminal REJECTED/UNKNOWN states.
- RLS is enabled and browser roles have no table or RPC privileges. Only the server service role may read or mutate bindings, commands and events.

This is storage and database RPC groundwork only. It does not yet provision terminal bindings, expose a user command API, connect the bridge poller, or execute MT5 orders. The queue migration has not been applied to the production Supabase project. No Start Bot control or REAL execution is enabled by this change.

## DEMO bridge command transport (server-side polling layer)

The MT5 bridge now has an optional Supabase-backed command transport layer, disabled by default:

- When explicitly enabled, the bridge verifies the incoming heartbeat against one pre-provisioned `mt5_terminal_bindings` row (account reference, user-owned binding, account mode, broker login, broker server and optional company) before refreshing its server-side heartbeat.
- The bridge polls `mt5_claim_execution_commands` only for a fresh, connected DEMO terminal and returns stable, unexpired, account-matched command envelopes. The poller now returns `STOP_BOT` only. A follow-up migration cancels previously queued/delivered `START_BOT` rows and prevents any new START command from being claimed; market-order, close and protection-modification rows also remain unclaimable until the broker execution release is separately approved.
- Terminal acknowledgements are passed to `mt5_ack_execution_command` with a unique event ID. Duplicate event IDs are idempotent; cross-account and REAL results are rejected.
- The Supabase service-role key remains on the bridge host only. It is never returned to the terminal or browser.
- Queue transport is opt-in via `MT5_COMMAND_QUEUE_ENABLED=true`; this setting is rejected for REAL bridge instances and requires `SUPABASE_URL` plus `SUPABASE_SERVICE_ROLE_KEY`. The existing telemetry-only deployment remains queue-disabled unless explicitly configured.

The server transport is not the MT5 EA command receiver. The current EA still sends telemetry only and does not poll this endpoint or execute orders. The bridge continues to report `orderSubmissionEnabled=false`; Start Bot and broker order execution remain disabled until terminal-side polling, idempotency, broker order submission, protective SL/TP verification, ticket reconciliation, restart recovery and MetaEditor/broker DEMO acceptance are implemented and tested.

## User-owned MT5 terminal pairing foundation

The authenticated `POST /api/mt5/pairing` route creates or revokes a server-owned terminal binding:

- The member signs in with the existing Supabase Auth session. The handler uses the authenticated user ID and a server-side service-role client; browser-supplied user IDs are never trusted.
- Pairing accepts the exact numeric MT5 login, broker server and optional broker company. DEMO and REAL identities can be registered separately; this is account identity only, not REAL trading authorization.
- A 256-bit random terminal bearer token is generated once. Only its SHA-256 hash is stored in `mt5_terminal_bindings`; the raw token is returned once with `Cache-Control: no-store`.
- The API refuses to create a binding until both `MT5_MULTI_TENANT_BRIDGE_ENABLED=true` and `MT5_BRIDGE_PUBLIC_URL` is configured as a clean HTTPS origin. The flag must not be enabled until the dynamic bridge token-hash authentication is deployed and tested. It never asks for, stores or forwards an MT5 master/investor password.
- Existing active bindings cannot be silently replaced. A member must revoke the old binding first; revocation clears the token hash and marks the binding REVOKED.
- The new token-hash columns are additive and the table remains inaccessible to browser roles.

This API is a pairing-record foundation, not a live connection flow yet. The multi-tenant bridge must authenticate the per-account token hash and validate the terminal heartbeat against the stored login/server before the UI should expose the pairing controls. Until that bridge mode is deployed and tested, the API safely returns a bridge-not-configured response and creates no binding.

## Multi-tenant bridge authentication (implementation under test)

The bridge now has a separate opt-in multi-tenant mode intended for a single secured Railway service serving multiple member-owned MT5 terminals:

- `MT5_MULTI_TENANT_MODE=true` selects the multi-tenant server. It requires `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`; the static single-account token/login/server environment variables are not used in this mode.
- Each terminal sends its account reference in `X-MT5-Account-Ref` and its one-time pairing token as a Bearer credential. The bridge looks up the server-owned binding and compares the SHA-256 token hash using a constant-time comparison.
- Heartbeat updates are fenced by account reference, mode, exact broker login and server, and cannot reactivate a REVOKED binding. The terminal's raw token is never stored in Supabase.
- Telemetry state is isolated per account reference. DEMO and REAL can both send telemetry, but only DEMO can poll the control queue.
- The container health check uses a minimal `/healthz` endpoint that returns no account data or secrets.

The multi-tenant bridge is deployed in Railway's `demo-test` environment at `https://mt5-multi-tenant-bridge-demo-test.up.railway.app` with a successful Railway health check. It uses 0.1 vCPU / 250 MB limits, one replica and no persistent volume. This verifies deployment and `/healthz`, not a real member-terminal connection. Keep `MT5_MULTI_TENANT_BRIDGE_ENABLED` false in the website environment and do not issue member pairing tokens yet. The EA now sends the account-reference header but still does not poll commands or submit orders. REAL remains telemetry-only; the command queue returns START_BOT/STOP_BOT controls only and never enables order submission.

## Command transport semantics and additional fail-closed rules

The current multi-tenant bridge has a DEMO-only durable command queue for `START_BOT` and `STOP_BOT`. The terminal EA has not yet integrated its poll/ack endpoints. The queue is therefore not an operational bot control path, and a queued or delivered command must never be displayed as an active bot.

- A `RECEIVED` acknowledgement proves only that a terminal accepted the command message. It does not prove that the strategy started, stopped, or placed/closed a broker order.
- The bridge refuses command polling and acknowledgements when the latest terminal heartbeat is stale or reports either terminal or broker disconnection.
- A command acknowledgement is account-scoped and event-ID idempotent. Reusing an event ID with a different command, outcome or evidence is rejected.
- A new acknowledgement arriving after command expiry is rejected. Exact replay of the original acknowledgement remains harmless.
- Revoking a terminal or resetting a revoked binding to `PENDING` automatically cancels queued/delivered controls. Re-pairing cannot replay an old Start/Stop request.
- REAL accounts cannot poll the DEMO command queue. Broker order commands remain unclaimable in the current release.
- Before enabling the website Start/Stop controls, the EA must poll, validate and apply controls; report a distinct applied/rejected result; and the website must display the verified state rather than infer it from HTTP acceptance.


## Loss-side tick-value requirement

The terminal must report both `SYMBOL_TRADE_TICK_VALUE` and `SYMBOL_TRADE_TICK_VALUE_LOSS`. The execution preflight uses only the latter to estimate adverse loss per tick. If the broker/terminal does not provide a positive loss-side tick value, order-intent validation fails closed and no order intent is prepared. The account's read-only telemetry can still be accepted so a missing risk value does not hide account/position monitoring. The generic tick value remains telemetry/specification context; it is not a fallback for risk sizing.

## Terminal trade-permission gate

A fresh broker quote is marked tradeable only when the symbol itself allows trading and the terminal reports all of `terminalConnected`, `brokerConnected`, `terminalTradeAllowed`, `mqlTradeAllowed`, `accountTradeAllowed` and `expertTradeAllowed` as true. A healthy network/quote alone is not authorization to open an order. Disabling MT5 AutoTrading, account trading permission or Expert Advisor trading permission makes the quote non-tradeable and blocks order-intent preparation.

## Dynamic MT5 position profit lock (70%)

The new `lib/mt5-profit-lock.js` helper calculates a direction-aware stop for each position using MT5's broker-reported BUY/SELL direction and the executable close-side quote. Once price moves into profit, the target SL locks 70% of the favorable entry-to-market price movement. It ratchets forward as profit grows and never loosens on a retracement. It rounds conservatively to tick size and defers changes that violate broker stop-distance rules. Unit coverage is in `test/mt5-profit-lock.test.js`.

The broker-confirmed position SL is intended to be the visible moving protection in MT5's chart and Trade/Positions panel. The helper calculates candidate stop updates, while the EA now applies a broker-side SLTP request only to verified bot-magic positions, checks quote age and stop/freeze distances, preserves TP, and re-reads the position to verify the broker-confirmed result. This protection path does not open or close positions. It still requires live paired-terminal DEMO acceptance testing before being treated as proven in the user's account; Start Bot remains disabled and REAL remains locked.

## Independent DEMO position-protection planner (non-executing)

`lib/mt5-demo-position-protection.js` now evaluates every supplied open position independently and delegates the 70% stop calculation to `lib/mt5-profit-lock.js`. It requires an explicitly verified DEMO account and exact account reference, excludes positions whose magic number is not the configured Young Tiger bot magic, and fails closed for cross-account snapshots, invalid position data, missing specifications and stale/future quotes. It does not truncate the set of already-open positions: the 15-position cap is an entry limit, while all existing bot-owned positions must remain eligible for protection.

The planner returns per-ticket decisions and is tested for BUY/SELL calculations, manual-position exclusion, account/mode mismatch, stale/future quote rejection and portfolios larger than 15 positions. The EA protection manager now performs the constrained broker SLTP update and verifies the resulting ticket/SL/TP snapshot. This is implementation and automated-test evidence, not proof of operation on the user's paired broker terminal; live DEMO acceptance remains outstanding.

## Durable command receipt versus broker application

Migration `202612020007_mt5_applied_command_evidence.sql` adds a distinct `APPLIED` terminal command state. `RECEIVED` remains only proof that the EA received a command; it must never be displayed as a successful broker action. `APPLIED` is accepted only with command-specific evidence: RUNNING/STOPPED bot state for controls, broker order ID plus filled volume and average fill for a market order, confirmed SL/TP and position ticket for protection changes, or confirmed closed/remaining volume for a close. REAL command rows remain structurally prohibited and the claim RPC still exposes only START_BOT/STOP_BOT.

This improves the durable protocol contract but does not make the EA execute commands. The EA currently sends `eaExecutionMode: TELEMETRY_ONLY`, has no command polling loop or CTrade calls, and does not emit APPLIED evidence. Order commands remain unclaimable until terminal execution code, broker integration tests and a separate review are complete.

## Gated website Start/Stop command API

`POST /api/mt5/control` now provides a server-side control-command creation boundary. It requires a valid signed-in user session, a binding owned by that user, an exact DEMO account mode, CONNECTED status and a heartbeat no older than five seconds. Only `START_BOT` and `STOP_BOT` are accepted. Commands expire after 30 seconds, and the bridge claim validator independently rejects any returned command with more than 60 seconds of remaining lifetime, payloads larger than 8 KB, duplicate command IDs/idempotency keys, or batches larger than 10. Account-scoped idempotency keys prevent duplicate actions, including concurrent retry races. A queued response explicitly reports `applied: false`; only a later terminal-confirmed `APPLIED` state can be displayed as applied.

The route is deliberately disabled unless `MT5_COMMAND_API_ENABLED=true`. Do not enable this flag in production or the test environment until the EA polls commands, applies controls, sends matching APPLIED evidence and passes terminal reconnect/replay tests. This API does not submit broker orders, close positions, modify SL/TP or activate the strategy.

## Verified implementation boundary — 2026-12-02

This section supersedes any earlier single-account or readiness wording above where it conflicts with the current code:

- The current EA source refuses to initialize unless the terminal is logged into a DEMO account and re-checks DEMO mode on every telemetry timer cycle. If the terminal account changes away from DEMO, telemetry is halted for that EA session. REAL account telemetry and REAL execution are excluded from this EA build. This is an additional terminal-side guard, not a substitute for server-side account binding or explicit live authorization.
- The Railway-hosted multi-tenant bridge and Supabase command queue are separate from the EA's telemetry loop. The EA now polls the DEMO-only ASCII Start/Stop protocol when both feature flags are enabled, journals command IDs for replay protection, and applies STOP by persisting STOPPED and cancelling bot-magic pending orders with broker confirmation. Its protection sidecar continues ticket-verified SL tightening on existing bot positions. It still has no strategy-driven market-entry executor or position-close executor.
- The command-store claim path is currently restricted to `START_BOT` and `STOP_BOT`. It validates account scope, DEMO mode, command state, UUID and idempotency-key uniqueness, delivery-attempt count, payload size, batch size and a short expiry window. This is queue-side validation only; it is not terminal-side execution or proof that a command was applied. The latest claim migration also requires the terminal heartbeat to fall between `clock_timestamp() - 5 seconds` and `clock_timestamp()` in both initial delivery and redelivery queries; a future-dated heartbeat cannot authorize command delivery. The disposable PostgreSQL CI job applies this migration before running the command-queue integration assertions.
- An `APPLIED` acknowledgement is not accepted merely because a terminal reports receipt. The bridge requires explicit confirmed terminal status and a recognized running/stopped bot state; the eventual EA must additionally provide command-specific evidence tied to broker-confirmed state.
- The 70% per-position profit-lock is implemented in the EA as a broker-side SLTP-only protection manager for verified bot-magic positions. It uses fresh Bid/Ask, stop/freeze constraints, preserves TP, and verifies the broker-reported result. This is not a market-entry or position-close executor and still requires acceptance testing on the user's paired DEMO terminal.
- Therefore the MT5 DEMO page's Start/Stop controls must remain disabled. Do not represent the account as execution-ready, do not place simulated trades as a substitute, and keep REAL execution locked.

### Remaining proof required

A complete terminal implementation, successful MetaEditor compile, and broker DEMO end-to-end evidence are mandatory before enabling controls. Evidence must cover command delivery and idempotent restart recovery; actual broker-visible DEMO orders; per-position SL/TP preservation and 70% stop modification; the 15-position new-entry cap without abandoning management of existing positions; manual-position exclusion; stop behavior; disconnect/reconnect; and broker-confirmed outcomes. Unit tests of the bridge or queue do not satisfy these terminal and broker proof requirements.


## Health reporting invariant

Both single-account and multi-tenant bridge health responses expose terminal connection, broker connection and market-data freshness separately. Their health `connected` flag requires fresh market data as well as a current terminal/broker connection. In the multi-tenant portfolio response, `connected` instead means the broker account snapshot and terminal/broker connection are current; `emergency.marketDataConnected` separately reports whether executable symbol quotes are fresh. This lets the strategy evaluate account-level loss/profit protection from a fresh position snapshot during a quote gap while still blocking all new entries and stale-quote market requests. This is status reporting only; order submission remains disabled.


## Account-protection priority during entry and quote gaps (2026-12-03)

- The MT5 DEMO scalping decision cycle now reads the fresh owner-bound broker portfolio and evaluates the persisted day-start/peak-profit guards before requesting symbol candles, analysing an entry, checking lot size, applying the 15-exposure entry cap, or considering the bot's START/STOP state.
- A daily-loss or protected-profit HALT therefore still produces exact non-executable close intents for bot-owned positions when there is no entry signal, no lot size is configured, the bot is stopped, the terminal emergency stop is active, or the symbol quote feed is unavailable. Manual positions remain excluded.
- The multi-tenant bridge now distinguishes a fresh broker account/position snapshot from fresh executable market quotes. The portfolio remains readable for protection while its account snapshot and heartbeat are fresh; health and symbol quote/market endpoints still report/block stale market data. `emergency.marketDataConnected=false` blocks new entry admission.
- This is a protection-priority and monitoring correction, not a liquidation implementation. The intents still carry `executionAuthorized:false`; broker-confirmed close execution, durable recovery and connected-terminal DEMO tests remain outstanding.
## Broker-snapshot proof for APPLIED order lifecycle (2026-12-03)
- The bridge no longer accepts a market-order APPLIED claim from terminal/broker flags and numeric fill fields alone. It also requires a fresh, same-account DEMO snapshot containing the exact broker deal tickets; those deals must match the reported order ticket, entry classification, aggregate fill volume and volume-weighted average fill price.
- A protection-modification APPLIED claim must match the latest broker position snapshot's actual SL and TP for that exact position ticket. This prevents a terminal response from claiming a successful stop update while the broker still shows the old protection.
- A close APPLIED claim must match the exact broker exit deal tickets, position identifier, aggregate closed volume and the remaining position volume in the latest snapshot.
- Missing, stale, future-dated, wrong-account, REAL-mode, duplicate, truncated or mismatched evidence fails closed. The multi-tenant bridge passes only its in-memory owner-scoped snapshot into this verification; the terminal cannot submit a replacement snapshot inside the acknowledgement.
- This is an additional server-side reconciliation gate and test coverage, not an order executor. Market-order, close and protection-modification commands remain unclaimable. The EA supports telemetry, durable STOP_BOT handling (including broker-confirmed bot-pending-order cancellation), and ticket-verified protective SL tightening for existing bot positions; it still has no new-entry or position-close executor. MetaEditor compilation and real broker DEMO terminal lifecycle tests remain required.

- The broker-evidence verifier also requires the configured non-zero Young Tiger magic number on every fill/exit deal and on a currently open position being modified. A manual position or deal cannot be used to satisfy a bot command acknowledgement.


- Protection APPLIED evidence is now bound to the exact broker position identifier as well as ticket and bot magic number. The verifier also compares the broker-reported direction and entry price, then independently proves the confirmed stop remains strictly between entry and the unchanged take-profit (BUY: entry < SL < TP; SELL: entry > SL > TP). A terminal echo, stale ticket reuse, wrong-direction stop or stop at/beyond TP cannot satisfy the acknowledgement.

## Owner-bound DEMO scalping preferences (2026-12-03)
- Added `mt5_demo_scalping_settings`, keyed to the exact owner/account/mode composite foreign key. The table stores the requested XAUUSD lot size only and structurally accepts DEMO mode only.
- Added authenticated `GET/PUT /api/mt5/scalping-settings`. Both operations verify the signed-in user owns the exact paired DEMO binding; invalid account references, non-finite/out-of-range lot sizes and unowned accounts are rejected. Browser users have no direct table privileges; the server service role is the only table reader/writer.
- The Trade DEMO page now loads the saved lot size for the selected paired account and persists changes automatically. A successful save explicitly does not enable execution.
- Added focused API tests for ownership, invalid lot sizes, authentication and disabled execution semantics.
- The settings table is now included in disposable PostgreSQL CI, with integration assertions for owner binding, DEMO-only mode, symbol and lot-size constraints, RLS and service-role-only access. The preference is not yet consumed by a continuous account-scoped strategy runner.
- The EA reports its explicit terminal-side `InpEmergencyStopActive` setting (default `true`) as `killSwitchActive`; the bridge validates and exposes that fresh value separately from `botEnabled`. This is terminal configuration, not a remote web toggle, and it does not enable execution.
- Account guard HALT decisions now include exact owner/account-scoped close-position intents for bot-owned positions only. These intents are non-executable and explicitly carry `executionAuthorized:false`; manual positions are excluded. A broker-confirmed close executor and restart-safe reconciliation are still required.


## Explicit terminal emergency-stop state (2026-12-03)
- The MT5 EA now reports the actual `InpEmergencyStopActive` input in each authenticated heartbeat as `killSwitchActive`; the bridge requires a boolean and exposes that exact fresh value in the owner-scoped portfolio.
- The input defaults to `true` (stopped). A deliberate DEMO-terminal configuration change is required to report `false`; this signal is separate from `botEnabled` and does not itself start the bot or authorize orders.
- Missing/malformed state is rejected at heartbeat ingestion, and stale heartbeat state remains unavailable. This closes the previous null-only emergency-state contract without hardcoding an inactive state in the bridge.
- The setting is terminal-side configuration, not a remote web toggle. Do not describe it as an independently remotely operated kill switch. The continuous runner, market-order executor, restart recovery and broker E2E remain outstanding.


## Website Start Bot fail-closed correction — 2026-12-08

The authenticated website MT5 control API refuses new `START_BOT` requests with `MT5_START_EXECUTOR_NOT_READY` before any database lookup or command insertion. A database migration also cancels older queued/delivered START rows and changes the terminal poller to deliver `STOP_BOT` only. The deployed bridge EA still has no strategy-driven market-entry executor, so neither the API nor a stale queue row can start a bot falsely.

This correction does not complete website execution. The next implementation phase must add the owner-bound strategy runner, a bounded and idempotent DEMO market-order command payload, terminal-side CTrade execution with broker revalidation, and broker-snapshot-backed APPLIED reconciliation. Start must remain blocked until those components compile and pass connected Exness DEMO acceptance tests.


The STOP-only queue restriction is enforced at both the authenticated API and the Supabase claim function. Integration coverage now asserts that a queued START row is not returned by the terminal poller and remains unexecuted. This is a fail-closed interim safeguard, not a substitute for the planned strategy runner and broker-order executor.

## Current-source correction — 11 December 2026

Some earlier historical checkpoints above predate the current EA command-control implementation. For the current consolidated branch, use this source-verified status:

- `YoungTigerBridge.mq5` has an opt-in timer-driven DEMO command poller, account-binding checks, expiry validation, a durable replay ledger and acknowledgement transport. The option remains disabled by default.
- `STOP_BOT` is supported: the EA durably disables new entries, cancels and verifies bot-owned pending orders, and keeps existing bot positions protected. It does not liquidate existing positions.
- `START_BOT` is intentionally rejected and cannot be represented as RUNNING. The website bridge has no enabled strategy-driven order executor.
- The server/SQL claim path remains control-only. Market-entry, per-ticket close and protection mutation validators/coordinator code are not yet connected to a claimable terminal command lifecycle.
- The standalone Tiger Scheme EA is a separate licensed product and does not close the website bridge gap.
- Website MT5 DEMO remains not execution-ready. Do not enable the website Start Bot control or issue pairing tokens for unattended execution until the coordinated broker lifecycle and real DEMO acceptance pass. REAL remains locked.

This correction supersedes the older statements above that the EA has no command poller at all; it does not change the no-order-execution boundary.
