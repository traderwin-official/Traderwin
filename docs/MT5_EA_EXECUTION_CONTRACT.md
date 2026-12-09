# Young Tiger FX MT5 DEMO execution contract

## Consolidated implementation status

**Implemented and covered by automated checks**
- Authenticated, account-bound MT5 DEMO telemetry, including complete positions and pending-order inventories, broker-native completed candles, and bounded broker-day deal history.
- Multi-tenant broker-day evidence validation and durable day-start balance / monotonic bot-floating-profit guard state. Missing, stale, incomplete or invalid evidence blocks strategy admission.
- Read-only MT5 scalping decision cycle with strict liquidity-sweep continuation, multi-timeframe context (including bounded weekend-session handling), fresh quote checks, broker tick/stop/freeze validation, automatic 0.25% equity-based risk sizing, a 2% portfolio-wide broker-calculated stop-risk ceiling, and a shared 15 bot-position-plus-pending-order cap.
- Fail-closed signed independent-evidence market gate shared by the website MT5 DEMO strategy and standalone Tiger Scheme EA; missing, stale or invalid evidence returns WAIT.
- Strategy admission now also requires authenticated emergency-state evidence from the same fresh portfolio snapshot; an active kill switch, broker disconnect, market-data disconnect, or missing emergency state blocks new intents before broker preparation.
- The EA heartbeat separately reports desired bot state (`botEnabled`), emergency-stop state (`killSwitchActive`), and protocol capability (`killSwitchSupported`). They are not interchangeable. `InpEmergencyStopActive` is an explicit terminal-side input that defaults to `true` (stopped); the heartbeat reports its current configured value and the bridge exposes that exact value only while the heartbeat is fresh. Setting it to `false` does not start the bot or authorize orders. It is not a remote web toggle. Strategy admission requires `botEnabled: true` and `killSwitchActive: false`; missing, malformed or stale state blocks new intents.
- Durable server execution-request ledger with immutable request payload/hash, idempotency protection, UNKNOWN-on-timeout behavior, and broker-evidence reconciliation.
- Authenticated DEMO-only Start/Stop command polling and EA replay journal. STOP disables new entries and cancels bot-magic pending orders; existing positions continue receiving the independent 70% favorable-movement SL protection manager.
- EA protection manager tightens SL only on verified bot-owned positions, preserves TP and manual positions, and confirms broker state after modification.

**Still blocking actual automated MT5 DEMO trading**
- The strategy cycle is not orchestrated as a continuously running owner/account-scoped runner.
- The execution ledger is not connected to the terminal command queue; the queue and EA protocol intentionally accept only START_BOT / STOP_BOT.
- START_BOT is deliberately rejected. No terminal market-order submission, full partial-fill/unknown recovery, or broker-confirmed close/cancel workflow for account-guard liquidation is enabled.
- The multi-tenant bridge requires verified broker-calculated stop-risk evidence for every bot-owned open position and pending order. Missing evidence blocks new strategy intents.
- No end-to-end test has yet been completed against the user's paired MT5 DEMO terminal. Automated tests and MetaEditor compilation do not prove broker execution.

The current EA therefore remains a telemetry/control/protection build, not an operating scalping bot. Website Start/Stop controls and order commands remain gated. This contract does not authorize orders, production deployment, or REAL execution.

## Non-negotiable execution boundary

- The first executable account mode is DEMO only. Reject REAL before parsing or dispatching any command.
- Capture the broker login and server at EA initialization. On every command, telemetry and position-protection cycle, verify the terminal is still connected to that exact DEMO login/server. If the user switches accounts or broker servers while the EA remains attached, halt command processing, telemetry and protection rather than acting on another account.
- Bind every request and command to the authenticated terminal account reference, broker login, broker server, account mode and terminal binding.
- The EA must independently verify terminal, MQL, account and expert trading permissions before a new entry.
- No command may be interpreted as permission to bypass risk limits, stale-quote checks, the session guard, kill switch, symbol allowlist or the 15-position entry cap. The strategy counts both open bot-owned positions and outstanding bot-owned pending orders against the same 15-exposure ceiling; manual positions/orders do not consume the bot's cap. The terminal snapshot must include an explicit pending-order array (an empty array is valid); missing inventory rejects the snapshot and cannot be normalized to zero exposure.
- The strategy engine remains the sole authority for entry direction and signal quality. The execution adapter may validate, size and submit an approved intent; it must not invent or rewrite a strategy signal.
- Manual positions must never be modified or closed by Young Tiger automation. Identify bot positions by the configured non-zero magic number and account binding, not by symbol alone.
- The same configured magic number must be passed into both single-tenant and multi-tenant bridge portfolio classification; never hardcode a second magic value in the multi-tenant path.

## Command lifecycle

The durable server ledger distinguishes receipt from broker application:

1. `QUEUED`: server has accepted a user intent.
2. `DELIVERED`: authenticated DEMO terminal has claimed it.
3. `ACKNOWLEDGED`: terminal has durably recorded receipt. This is not execution success.
4. `APPLIED`: terminal has supplied command-specific evidence and broker confirmation.
5. `REJECTED`, `UNKNOWN`, `EXPIRED`, `CANCELLED`: terminal or server has safely stopped the command.

The EA already persists START_BOT/STOP_BOT command IDs and idempotency keys before changing its local desired-state latch. For future order commands, the EA must persist the command ID and idempotency key before any broker side effect. On timeout or restart it must reconcile the broker's open positions and recent deal history before retrying. Never resubmit a market order merely because the HTTP response was lost.

A duplicate command ID must return the stored result and must not create a second order. An expired, revoked, wrong-account or REAL command must be rejected without a broker call. The server's claim RPC currently permits only `START_BOT` and `STOP_BOT`; order/protection command types are intentionally not claimable because no EA order executor exists yet. MetaEditor compilation validates the current telemetry/control EA only; it is not evidence of order execution.

## Start and stop semantics

- Current build: `START_BOT` is rejected with an unconfirmed/unknown bot state and the rejection is durably replayed. It must not report RUNNING until an actual strategy and broker execution engine are implemented and validated.
- Current build: `STOP_BOT` persists STOPPED, disables the local desired-state latch, and requests cancellation of every pending order carrying the configured bot magic number. Each removal must receive a broker success response and the terminal must re-read the order inventory to confirm that no bot-owned pending order remains. If any order ticket cannot be read/selected during either inventory pass, treat the inventory as incomplete and report UNKNOWN; never skip an unreadable row and claim STOPPED. If persistence or cancellation cannot be confirmed, the command is reported UNKNOWN. A durable PENDING STOP is safely replayable: it re-runs the idempotent disable/cancel checks. Existing positions are not closed and continue receiving SL protection.
- Future executor contract: once the broker lifecycle exists, START must pass all DEMO safety gates before running; STOP must block new entries, cancel bot-owned pending orders, and continue managing existing bot-owned positions. A stop request must not silently abandon protective SL/TP management.
- Emergency shutdown is distinct from ordinary stop: block entries first, cancel pending bot orders, then close only bot-owned positions if the explicit emergency policy requests liquidation. Record each broker-confirmed close independently. If disconnected, report shutdown as unconfirmed and never claim success.

## Market execution contract

Before any order:
- Require a fresh quote and current broker heartbeat; fail closed on stale, future-dated or missing data.
- Confirm symbol is approved and tradable, trade mode permits the requested side, and bid/ask are valid.
- Recalculate volume from the conservative loss-side tick value, tick size, stop distance, account currency conversion and volume min/max/step. Reject unknown conversions or zero/missing loss-side tick value.
- Enforce per-position risk, aggregate open risk, free-margin reserve, daily loss guard, session guard and the maximum of 15 concurrent bot positions. The cap blocks new entries only; it must never truncate management of already-open positions.
- Attach broker-side protective SL and final TP to the initial order whenever supported. If the broker cannot confirm the required protection, do not report the trade as successfully applied; apply the explicit fail-safe policy rather than leaving an unprotected position.
- Record broker order/deal ticket, actual filled volume and average fill price. Partial fills and re-quotes must be reconciled against broker state before deciding whether a retry is safe.

## Durable execution ledger and fill reconciliation

- Every provider mutation reserves an immutable idempotency record before dispatch. The normalized request payload is retained with its SHA-256 so later broker evidence can be checked against the exact original intent.
- A timeout or interrupted dispatch remains UNKNOWN/DISPATCHING and is never automatically resubmitted. A repeated idempotency key returns the existing state; a different payload using that key is rejected.
- A provider ACCEPTED/SUBMITTED response is not a broker fill. It remains SUBMITTED until a fresh authenticated MT5 DEMO snapshot corroborates the exact order ticket, symbol, side, bot magic number, position identity, fill volume and weighted average price against the immutable request.
- Only the evidence verifier may transition a market-order ledger row to RECONCILED/FILLED or RECONCILED/PARTIALLY_FILLED. The evidence hash, broker identifiers and reconciliation timestamp become immutable.
- This ledger/reconciliation module is a server-side building block. It is not yet wired to the terminal command queue or the user-facing scalping controls, and it does not authorize market orders. START_BOT and order submission remain disabled until the complete terminal executor, recovery path and end-to-end DEMO test are reviewed together.

## Independent per-position protection

The 70% favorable-price stop lock is a sidecar manager, not part of signal generation.

- Iterate every currently open bot-owned position on every fresh quote/timer cycle; do not stop after the first position or after 15 when managing existing positions.
- BUY: calculate from Bid. SELL: calculate from Ask.
- Preserve the original TP, entry, direction and volume. Modify only SL.
- Keep BUY SL strictly above entry and strictly below TP. Keep SELL SL strictly below entry and strictly above TP.
- Round conservatively to the symbol tick size and respect both broker stop and freeze distances. If the broker rejects a modification or the safe interval is empty, retain the last broker-confirmed SL and report the reason.
- Ratchet only in the protective direction. Never loosen an existing SL after retracement.
- Do not mark a change APPLIED until the terminal receives broker success and re-reads the position to confirm the resulting SL and unchanged TP.
- TP remains an independent exit path. The moving SL is the second exit path; neither is represented as a guaranteed net currency profit because of spread, commission, swap, gaps and slippage.

## Broker-native completed candle telemetry

The authenticated MT5 DEMO snapshot now includes 180 completed M1, 120 completed M5, 60 completed M15, 40 completed H1 and 30 completed H4 candles per configured symbol, sourced directly from terminal history with `CopyRates`. The forming candle is excluded. The EA checks OHLC bounds, timeframe alignment and timestamp ordering. If any timeframe is unavailable or incomplete, it omits all five candle arrays for that symbol while still publishing the otherwise complete account/position/quote snapshot; this prevents a history warm-up gap from hiding broker inventory or interrupting portfolio monitoring. The bridge validates all five arrays together when present, including bounded lengths, OHLC values, timeframe alignment, ordering and timestamp sanity. The strategy adapter selects only the newest contiguous suffix per timeframe, so weekend/session gaps reset strategy warm-up instead of being bridged. Legacy telemetry clients that omit candle arrays remain compatible, but they cannot supply scalping analysis inputs.

These arrays are broker-native telemetry, not an execution signal. The analyser/website still needs a server-side owner-bound reader to consume them, apply quote/candle freshness and spread limits, and then pass a candidate through the separate risk and execution boundary. No order execution is enabled by this change.

## Recovery and reconciliation

On initialization, reconnect and every command retry:
- Re-read account identity, current open positions, pending orders and recent deal history. The telemetry snapshot now carries bounded pending-order and recent-deal inventories for this reconciliation; they are observations only, never executable instructions.
- Reconstruct bot-owned positions by account + magic + broker ticket; never infer ownership from symbol alone.
- Compare desired bot state with observed broker state and repair only actions that are provably missing.
- Treat uncertain submissions as UNKNOWN until reconciled. Never duplicate an order to resolve uncertainty.
- If heartbeat/quote freshness expires, block entries and new SL modifications. Continue to rely on already-attached broker-side SL/TP; resume manager updates only after fresh verified telemetry returns.

## Durable MT5 DEMO account-guard state

- Added a service-role-only daily guard-state table keyed by exact paired account and broker day. The baseline is immutable for that account/day; the bot floating-profit peak is updated atomically and can only increase.
- The RPC refuses to initialize from a current balance. It requires complete MT5 account-history coverage spanning the broker-day opening boundary, a positive day-start balance, a hashed history-evidence record, and a fresh owner-matched DEMO snapshot with its own evidence digest.
- The server repository validates exact DEMO identity, broker login/server, evidence digests, timestamps and returned row identity before exposing the state shape consumed by the account guard planner. The terminal reports net open-position floating P/L as `POSITION_PROFIT + POSITION_SWAP`; both components must be finite before the snapshot is published, ensuring overnight swap is included in the portfolio peak/giveback guard.
- Migration and disposable-PostgreSQL integration coverage verify baseline immutability, monotonic peak tracking, unverified-baseline rejection and browser-role denial.
- **Broker-day baseline collection is implemented:** the EA now performs a broker-server-local midnight `HistorySelect`, publishes every selected deal in a bounded `brokerDayHistory` envelope (maximum 250 deals), and withholds the envelope rather than truncating it when selection or any row is unreadable. The authenticated multi-tenant bridge independently validates the account binding, broker login/server, broker UTC offset, midnight boundary, timestamps, unique deal tickets, declared count, finite financial fields and current-balance match. It derives the evidence digest server-side and persists the immutable day-start baseline plus monotonic bot-floating-profit peak through the service-role RPC. The resulting guard state is attached to the authenticated portfolio snapshot and consumed by `evaluateMt5DemoScalpingCycle`; missing, stale, invalid or over-limit history clears guard state and blocks new entries. This makes daily/portfolio guard-state initialization operational for connected DEMO terminals, but does not enable order submission or complete the separate strategy-runner/terminal-execution lifecycle.

## User-entered scalping lot size

The scalping start flow has one manual trading input: **lot size per trade**. The user enters it before requesting Start Bot; strategy, entry timing, direction, stop-loss, take-profit, concurrency and position management remain automatic. The user does not enter a symbol-specific order, direction, SL or TP for each trade.

The server passes this exact requested volume into the MT5 intent builder. It must match the broker's minimum, maximum and volume step exactly; the platform must not silently round or replace the user's chosen size. The bridge calculates the buffered monetary loss using the broker's loss-side tick value and the live stop distance. If the chosen size exceeds the 0.25% account-balance risk budget, fails broker volume rules, or cannot be supported by verified margin, the entry is rejected and the bot must not start trading with a different size. A missing/invalid lot size blocks signal admission.

This is a required Start Bot input, not an execution-enablement claim. The lot-size UI and read-only strategy intent are not yet connected to a complete terminal order executor. Start/Stop remain disabled until the broker execution lifecycle and connected DEMO tests pass.

## Required test evidence before enabling DEMO controls

1. MetaEditor compile on the supported MT5 build with no errors; archive compiler output and EA version.
2. DEMO-only account gate: REAL account cannot start, poll executable commands or submit an order.
3. Start/stop command replay, duplicate delivery, expiry, revocation and restart tests.
4. One market order confirmed in the MT5 terminal and visible in account history; timeout/restart must not duplicate it.
5. 15 concurrent bot positions with independent tickets, stops and targets; 16th entry blocked while all 15 continue to be managed.
6. BUY and SELL protection tests: SL advances with favorable price, never loosens, stays strictly between entry and TP, and TP remains unchanged.
7. Manual positions excluded from protection and emergency close.
8. Broker stop/freeze rejection, stale quote, disabled trading, margin rejection, partial fill and disconnect cases.
9. TP exit and moving-SL exit independently observed in broker deals/history.
10. Reconnect recovery and emergency shutdown verified on DEMO, including an unconfirmed result when terminal connectivity is lost.

Until every required test is evidenced, the website Start/Stop controls stay disabled, production stays unchanged, and REAL stays locked.


## Server-side broker evidence requirements (2026-12-03)
The bridge now verifies order/position APPLIED evidence against the latest owner-scoped DEMO snapshot before calling the durable acknowledgement RPC:

- Market fills must include the exact broker deal ticket list. Every listed deal must belong to the reported broker order, be an entry/in-out deal, and the aggregated deal volume and volume-weighted average price must match the reported fill.
- Protection changes must be confirmed by re-reading the same position ticket and matching its current SL and TP. TP must remain unchanged.
- Position closes must include exact exit deal tickets for the same position. MT5 `DEAL_POSITION_ID` is matched to the position’s `POSITION_IDENTIFIER`, not `POSITION_TICKET`; the current ticket is separately used to locate any remaining open volume. Their aggregate volume and the remaining open position volume must match the broker snapshot.
- The snapshot must be fresh (five seconds maximum), non-future-dated, DEMO-mode and bound to the same account reference. Missing history, stale data, duplicate tickets or mismatches reject APPLIED.
- The brokerDealTickets field is execution evidence, not an order instruction. It is required for both market-fill and close reconciliation.

This server gate is covered by pure reconciliation tests and a multi-tenant HTTP integration test. It does not enable the claim RPC for order commands or replace MetaEditor compilation and terminal testing.


## Terminal wire protocol decision (2026-12-03)

The first EA command channel will use a bounded, fixed-field ASCII line protocol rather than importing an unverified third-party MQL5 JSON parser. This avoids a commercial redistribution dependency and removes arbitrary nested payload parsing from the initial Start/Stop control path. HTTPS and the existing per-terminal bearer-token authentication remain mandatory; this format is not an authentication mechanism.

### Version 1 command record

A command response contains exactly one record per line:

`YTMT5CMD1|<command-uuid>|<account-uuid>|DEMO|<command-type>|<idempotency-key>|<expires-unix-seconds>\n`

Rules:
- The first token must be exactly `YTMT5CMD1`; there are exactly seven fields.
- UUID fields must be canonical UUIDs. The account UUID must equal the EA's configured account reference.
- Account mode must be exactly `DEMO`. Reject any other mode before dispatch.
- Command type is an exact allowlist: `START_BOT` or `STOP_BOT`. Unknown types are rejected, never ignored or mapped to a default.
- Idempotency key is 1–128 ASCII characters from `A-Z a-z 0-9 . _ ~ -`; delimiter, whitespace and control characters are forbidden.
- Expiry is an unsigned base-10 Unix timestamp in seconds with no sign, decimal point or exponent. Reject expired commands and commands more than 60 seconds into the future.
- A line is limited to 512 bytes. Reject CR, NUL, non-ASCII bytes, extra fields, missing fields, blank records and trailing non-whitespace data. Do not truncate malformed input.
- An empty queue uses the exact response `YTMT5EMPTY1|<account-uuid>|DEMO\n`; it is not a command.

### Version 1 acknowledgement record

The acknowledgement body is one line:

`YTMT5ACK1|<event-uuid>|<outcome>|<terminal-status>|<bot-state>\n`

- Exactly five fields; maximum 256 bytes; same strict ASCII, delimiter and control-character rules.
- `outcome` is one of `RECEIVED`, `APPLIED`, `REJECTED` or `UNKNOWN`.
- `APPLIED` is currently valid only for `STOP_BOT` with `terminal-status=CONFIRMED` and `bot-state=STOPPED`. `START_BOT` remains rejected until a real strategy and broker-order executor can prove that RUNNING means the bot is actively operating.
- Non-APPLIED outcomes must use `terminal-status=UNCONFIRMED`; bot-state is `UNKNOWN`. They must never be displayed as successful execution.
- The command UUID is taken from the authenticated URL path, not from the acknowledgement body. The EA uses the globally unique command UUID as the stable event UUID, so every replay of that command sends the same event identity. The text endpoint rejects an acknowledgement whose event UUID differs from the command UUID in the URL; the legacy JSON endpoint remains separately compatible.
- The bridge still resolves command type from its private durable ledger. Terminal-supplied fields cannot change command type, account, mode, or broker evidence.

### Implementation and enablement boundary

This is a protocol specification, not a claim that the EA parser or text endpoints have been implemented. The implementation must add bounded byte readers, exact field-count and character validation, durable command/event replay storage, and route-level DEMO/account/heartbeat gates with integration tests. No order command is included in v1. JSON telemetry endpoints remain unchanged. The command queue stays disabled until the EA is implemented, compiled in MetaEditor, and verified against a broker DEMO terminal.


## ASCII control transport implementation status (2026-12-03)

- Added a strict server-side codec for the seven-field `YTMT5CMD1` command record, explicit empty-queue record, and five-field `YTMT5ACK1` acknowledgement. It enforces ASCII/control-character rules, exact field counts, canonical UUIDs, account binding, DEMO-only mode, command allowlist, idempotency-key grammar, expiry bounds and command-specific APPLIED state evidence.
- Added authenticated multi-tenant `GET /v1/terminal/commands.txt` and `POST /v1/terminal/commands/:id/ack.txt` endpoints. They reuse the existing terminal bearer-token/account binding, fresh heartbeat checks, durable claim/ack store and broker snapshot validation. The existing JSON telemetry and control endpoints remain unchanged.
- Added unit and HTTP integration tests for valid command delivery, malformed records, cross-account and REAL-mode rejection, invalid APPLIED acknowledgements and replay-safe durable acknowledgements.
- These are bridge-side components only. The MQL5 EA still does not poll these endpoints or persist command/event replay state, and it still has no strategy execution or broker order adapter. The bridge flags remain disabled by default; no trade can be opened by this change.
- GitHub Actions are running for the current branch head. MetaEditor compilation and a connected broker DEMO terminal test remain required before Start/Stop controls can be enabled.


## EA command executor implementation (2026-12-03)

- The EA now has an opt-in DEMO-only command poller for the fixed-field ASCII protocol. It polls the authenticated text endpoint, bounds response size and batch count, validates exact fields, UUIDs, account binding, DEMO mode, command allowlist, idempotency key and expiry, and posts the corresponding acknowledgement.
- A terminal-common-files journal records each command before changing the local desired state. Duplicate deliveries replay the same stable event ID and prior outcome; a command left in PENDING after interruption is reported UNKNOWN and is not applied again. The desired Start/Stop latch is persisted as an MT5 terminal global variable.
- The poller is disabled by default through `InpEnableDemoCommandControl=false`. It refuses to poll outside DEMO and reports `DEMO_CONTROL_V1` only when explicitly enabled. The server-side queue flags must also be enabled before the EA can receive commands.
- Important scope boundary: this EA control implementation only persists the desired RUNNING/STOPPED state. It does not contain the scalping signal engine or broker order/protection execution adapter and does not place trades. The website must not present this as a trading bot that is already executing orders. Order submission remains disabled.
- Added a Windows GitHub Actions workflow that installs MetaTrader 5 and invokes MetaEditor in command-line compile mode, then checks the compiler log and generated EX5 artifact. The workflow result is the required compile evidence; a connected broker DEMO terminal test is still a separate runtime verification and is not simulated by CI.


## APPLIED acknowledgement hardening (2026-12-03)

- The server command store now allows APPLIED only for STOP_BOT with confirmed STOPPED evidence. START_BOT cannot be marked APPLIED while this EA has no strategy/order executor; market-order, protection and close command acknowledgements are also rejected before the database acknowledgement RPC.
- The EA's durable journal now accepts APPLIED only with STOPPED. A locally recorded RUNNING/APPLIED result is treated as journal corruption and fails closed.
- Regression tests cover START_BOT false-success prevention, order/protection/close APPLIED rejection, and the valid STOP_BOT control path.
- This is a safety restriction, not an execution milestone. The bridge remains control/telemetry only; no broker orders are placed or managed.


## DEMO account-level loss and portfolio guard planner (2026-12-03)

- Added a pure, fail-closed account guard planner for the requested 20% daily loss threshold measured from the persisted day-start balance against current account equity. Floating losses therefore count before they are realized.
- At the daily threshold, the planner blocks new entries, requests the bot halt and flags bot-position liquidation as required.
- Added the portfolio floating-profit guard: once the persisted peak reaches USD 20, it protects 80% of that peak; a retracement to or below the protected floor blocks entries and requests bot halt/liquidation. The peak is monotonic and must be persisted by the future executor.
- The planner is DEMO-only, account-reference/day-key bound, and currently requires USD account currency because verified conversion is not implemented.
- This module is calculation-only. It does not persist the daily baseline/peak, cancel orders, halt an EA, close positions or execute any broker action. Those actions remain unavailable until wired into the real MT5 executor and verified on a broker DEMO account.
- Added unit tests for day-start drawdown, floating-loss inclusion, the 20% threshold, USD 20 / 80% portfolio floor, monotonic peak, identity/mode/currency failures and immutability.


## MT5 DEMO broker-side position protection (2026-12-03)

- The EA now includes a DEMO-only native MQL5 protection sidecar that scans the complete open-position inventory on both tick and timer events. It uses `MqlTradeRequest` / `MqlTradeResult` directly and submits only `TRADE_ACTION_SLTP`; it has no `CTrade` dependency.
- It considers only positions whose broker-reported magic number equals the configured Young Tiger magic number. Manual positions are excluded.
- For each eligible position with a valid existing TP, it requires a non-future broker tick no older than three seconds, calculates the 70% favorable-price stop lock using Bid for BUY and Ask for SELL, rounds conservatively to the symbol tick size, and checks both stop and freeze distances.
- The sidecar submits only `TRADE_ACTION_SLTP` requests; it cannot send market or pending entries. It only tightens SL and preserves entry, direction, volume and the original TP. It does not open orders or close positions.
- A modification is treated as confirmed only after the trade-server return code is successful and the EA re-reads the same position to verify the new SL and unchanged TP.
- Protection continues independently of the bot's desired RUNNING/STOPPED latch so existing bot-owned positions are not abandoned when Start is stopped. It remains gated by DEMO mode and terminal/account trading permissions.
- This is a terminal-side protection implementation, not a complete trading engine. START_BOT is still rejected; no scalping signal dispatch, market-order entry, pending-order cancellation, full reconciliation/recovery, or emergency liquidation is implemented. The website controls remain disabled pending full validation and connected broker DEMO tests.


## Fail-closed broker snapshot inventory (2026-12-03)

- The EA now builds position, pending-order and recent-deal snapshot sections before publishing the account snapshot.
- If a position or pending-order row cannot be selected, pending orders exceed the 500-row bound, recent deal history cannot be selected, or recent deals exceed the 500-row bound, the EA withholds the entire account snapshot instead of publishing a partial inventory.
- The heartbeat may still be sent so terminal connectivity remains visible, but the prior account snapshot ages naturally and must fail freshness checks. This avoids treating missing positions/orders/deals as if the broker confirmed their absence.
- Recent deal history is no longer silently truncated to the last 100 rows; all rows are included when within the bound.
- Added source-contract tests for inventory failure detection, bounded full-history handling and snapshot withholding.

- The same completeness gate now covers every configured market-data symbol: an unavailable symbol or missing/invalid broker tick withholds the whole snapshot rather than silently publishing a reduced symbol list.
- This is telemetry/reconciliation hardening only. It does not enable order submission or make the terminal executor complete.


## Broker fill evidence bound to immutable order intent (2026-12-03)

- Market-fill verification now requires the immutable server-side order intent as a separate input. The intent binds the expected broker symbol, BUY/SELL direction, requested volume, stop-loss and take-profit corridor; the terminal acknowledgement cannot redefine these fields.
- Each corroborating broker deal must match the exact order ticket, symbol, BUY/SELL deal type, Young Tiger magic number and an opening/in-out entry classification. All selected fills must belong to one broker position identifier.
- Aggregate deal volume must match the reported fill and may not exceed the originally requested volume. The volume-weighted average fill price must match broker history.
- This closes a false-positive gap where valid bot-owned deals for a different symbol or opposite side could otherwise corroborate a claimed order.
- Regression coverage includes wrong symbol, wrong side, wrong broker deal type, invalid intent, overfill, partial fill and duplicate/inconsistent deal evidence.
- This verifier is still not wired to an MT5 order executor or an acknowledgement route. It is a stricter verification building block, not proof that market orders can currently be submitted.


## Database APPLIED acknowledgement hardening (2026-12-03)

- The durable Supabase acknowledgement RPC now allows APPLIED only for the currently implemented STOP_BOT control, and only with terminal-confirmed STOPPED state.
- START_BOT remains blocked because no strategy executor is deployed. PLACE_MARKET_ORDER, MODIFY_PROTECTION and CLOSE_POSITION remain blocked because the EA has no broker order executor and terminal-supplied JSON is not independent broker evidence.
- The application command store already enforced this narrower allowlist; the database function now mirrors it so a direct service-role RPC cannot bypass the application guard.
- PostgreSQL integration coverage now verifies that apparently complete terminal-supplied order/protection/close evidence is rejected and the durable command remains DELIVERED. The same test also verifies START_BOT cannot be marked APPLIED.
- This does not enable order commands, does not enable the queue for trading, and does not alter production. Only STOP_BOT remains eligible for APPLIED.

## Authenticated strategy market-data read path

The single-account and multi-tenant MT5 bridge now expose `GET /v1/accounts/:accountRef/symbols/:symbol/market`. It requires the existing terminal bearer authentication, a current owner-bound heartbeat/snapshot, and DEMO account mode. The response maps the terminal snapshot into the scalping analyser's MT5 quote contract: broker/account identity, symbol, Bid/Ask, server-receive timestamp, and completed M1/M5 candle arrays. Missing or malformed candle history is denied by the market-data endpoint without invalidating the account snapshot. The endpoint is read-only and does not expose an order-submission action.

`lib/mt5-demo-scalping-strategy.js` now provides the server-side read-only decision-cycle integration. It loads this paired MT5 DEMO feed, invokes `analyseScalping` with the strict liquidity-sweep/reclaim/continuation gate forced on, and requires a matching fresh DEMO portfolio before a qualified candidate can advance. It enforces the 15-open-bot-position ceiling, reads the verified USD account balance, reserves a 0.25% per-trade risk budget, and asks the adapter to build a fresh-quote, broker-tick-aligned market-order intent using the broker's loss-side tick value and a 10% sizing buffer. Protective prices are rounded conservatively (BUY SL down/TP up; SELL SL up/TP down), then checked against broker stop/freeze distances, spread, direction and a 1.5R–3R final target. The resulting `ORDER_INTENT_READY_FOR_EXECUTOR` remains explicitly `executionAuthorized: false`; WAIT decisions do not prepare an order. Before preparing any order intent, the strategy cycle now requires a trusted server-supplied durable account-guard state: account reference, matching day key, day-start balance and prior peak bot floating profit. It evaluates the 20% day-start-equity loss limit and the $20/80%-retention portfolio guard against the current broker equity and bot-owned floating P/L. Missing or invalid baseline/peak state blocks new entries; a breached guard returns `HALT_REQUIRED` and signals that the future executor must cancel bot pending orders and close bot positions with broker confirmation. This cycle only calculates the halt/close requirement; it does not itself cancel or close broker orders. The module never submits, queues or closes orders. Regression tests cover DEMO identity, WAIT behavior, portfolio identity, the 15-position ceiling, tick-aligned protective levels, risk budget and non-executable output. No browser-side terminal token exposure is permitted. Risk authorization, durable execution journaling, terminal market-order submission, broker-confirmed reconciliation/recovery and account-guard enforcement remain separate required stages.



## Broker-day history evidence contract (DEMO guard-state integration)

The durable account-guard repository must not be initialized from the current balance alone. The terminal snapshot producer and bridge must agree on a complete broker-server-day history envelope before a day-start baseline can be persisted.

Required envelope for the eventual protocol integration:

- Account identity is the authenticated DEMO binding: account reference, MT5 login and exact broker server. The bridge must reject any mismatch before accepting history.
- The terminal computes broker-server midnight from estimated `TimeTradeServer()` and selects history from that boundary through the snapshot time. UTC calendar midnight must not be substituted for broker-server midnight. It supplies the broker UTC offset in seconds captured with the snapshot; the server validates that the UTC instant plus this offset is exactly 00:00 on the declared broker day key. A broker day may therefore begin on the previous UTC calendar date.
- The selected deal count must be within a strict configured cap. A failed `HistorySelect`, a count above the cap, an unreadable ticket, a duplicate ticket, an invalid timestamp, or a non-finite financial field marks the entire history envelope incomplete. Never truncate and label it complete.
- The evidence set must include every deal type that can affect account balance, not only symbol trades. Preserve deal ticket, type, entry classification, broker timestamp, profit, commission, swap and fee. Do not discard balance/credit/charge adjustments merely because they have no symbol, volume or execution price.
- The bridge validates that every deal timestamp is within the declared broker-day interval and no later than the snapshot, that tickets are unique, and that the declared count equals the received count. The bridge derives a canonical digest from the validated ordered evidence; a terminal-supplied boolean or digest alone is not proof.
- Day-start balance is derived only after the full balance-affecting deal set is validated, using current broker balance minus the signed sum of all balance-affecting deal components. If any deal type's balance effect is not understood, initialization fails closed rather than guessing.
- The broker day key, UTC offset and interval are included in the canonical evidence digest and persisted with the immutable baseline. If the broker offset cannot establish the declared local midnight (including a DST transition ambiguity), baseline creation fails closed rather than assuming UTC midnight.
- The same authenticated snapshot updates the monotonic peak bot-owned floating profit. Older snapshots cannot roll the state back; stale/future snapshots are rejected.

The current server-side evidence builder requires an explicit bounded broker UTC offset and validates the actual local-midnight instant; it also permits a small pre-midnight history-selection lookback for boundary diagnostics, but it explicitly rejects any deal earlier than `dayStartAt` from the balance calculation. The declared deal count covers the exact payload; callers must still prove that the terminal selected the full broker-day interval and did not truncate it. A pre-midnight deal must never be subtracted from the new day's opening balance.

The EA now performs a broker-server-local midnight `HistorySelect` and publishes a bounded `brokerDayHistory` envelope containing every selected deal's ticket, deal type, timestamp, profit, commission, swap and fee, plus the account identity, broker UTC offset, declared count and balance snapshot. It rejects unreadable rows and histories above 250 deals instead of truncating them. Both the multi-tenant and legacy bridge validators independently check account identity, broker-day midnight, offset, timestamp bounds, unique tickets, declared count, finite financial fields and the current-balance match. Older telemetry payloads remain accepted for monitoring compatibility, but they do not contain proof and cannot initialize the daily guard. The envelope is limited to 250 deals to remain within the bridge's bounded request size; if a broker day exceeds that limit, guard initialization fails closed.

The multi-tenant bridge now converts the validated envelope into a canonical server-derived baseline using `buildMt5BrokerDayHistoryEvidence`, computes a separate bot-position snapshot digest, and persists the immutable day-start balance plus monotonic floating-profit peak through `createMt5DemoAccountGuardStateRepository` and its service-role-only Supabase RPC. The portfolio endpoint exposes only the persisted owner/account-bound state; the adapter carries it into the strategy cycle, which ignores caller-supplied baselines and blocks entries if the persisted state is missing. Non-USD valuation or persistence errors clear the in-memory guard state while leaving portfolio monitoring available. The legacy single-account bridge validates the envelope but does not yet persist/serve the guard state. No connected broker DEMO runtime test has yet verified the multi-tenant flow, and this does not add market-order execution or liquidation.


## MT5 broker-clock normalization (2026-12-03)

MT5 `MqlTick.time_msc` and `MqlRates.time` are broker-server timestamps, while the multi-tenant bridge validates quote and candle timestamps as UTC. The EA now estimates the current broker UTC offset from `TimeTradeServer() - TimeGMT()`, rounded to whole minutes and bounded to ±14 hours, and subtracts that offset before serializing quote milliseconds and completed-candle epochs. Invalid or unavailable offsets withhold the affected feed data rather than publishing a timestamp with an unknown timezone. Broker-side position protection continues to compare raw tick timestamps against `TimeTradeServer()`, because both values are in broker-server time. Broker-day deal timestamps were already normalized to UTC using the same offset before evidence validation.

This is necessary for non-UTC broker servers: without normalization, the bridge can classify a fresh quote as stale/future and reject the candle arrays, preventing the MT5 strategy adapter from receiving usable market data. Automated EA contract tests assert the offset calculation and both quote/candle conversions; MetaEditor compilation and an actual paired DEMO terminal test remain required. Historical candles around a broker daylight-saving transition remain subject to the terminal's current-offset approximation; a timezone-aware historical offset source would be needed to eliminate that edge case completely.
