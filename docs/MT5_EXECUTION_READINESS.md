# MT5 execution readiness contract

## Primary broker target

MetaTrader 5 is the primary broker execution target for Young Tiger FX. The MT5 path is a separately hosted, authenticated service running beside a broker-authorized MT5 terminal. The website, Vercel functions and strategy worker must not attempt to import the desktop terminal or store a user's MT5 master password.

The bridge must report the broker's exact symbol name. Do not assume that `XAUUSD`, `XAUUSD.a`, `XAUUSDm` or another suffix are interchangeable. Symbol mapping is explicit and account-specific.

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
- Recalculate monetary risk using the broker's contract/tick value and account-currency conversion. If conversion or tick-value metadata is not verified, block the order.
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

## Non-goals

This contract does not create an MT5 terminal, establish broker permission, certify strategy profitability, or authorize live trading. Do not claim the MT5 bot is connected or ready until a real broker DEMO terminal and the full order lifecycle have been tested.
