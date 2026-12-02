# Shared MT5 DEMO + REAL execution protocol — design and acceptance gates

**Status: shared design only. No order-capable endpoint or EA execution code is enabled.** DEMO and REAL are intended to use one shared protocol, command envelope, queue, EA, lifecycle, reconciliation and monitoring implementation. At present, only the account-mode policy, signed PREPARE envelope, immutable PREPARE database ledger, read-only telemetry bridge and isolated HMAC helper exist. There is no terminal poll/ack transport or broker order lifecycle. DEMO is the first acceptance environment; REAL is a separately locked release profile, not a second build. The existing bridge remains telemetry-only and its kill switch remains active.

## Goals and non-goals

- MT5 is the primary broker integration. The terminal is the authority for account identity, symbol rules, executable prices, margin, fills, positions and trade-server results.
- The shared MT5 terminal protocol supports both `DEMO` and `REAL` account modes. The first broker execution target is one explicitly configured MT5 DEMO account. The legacy website paper DEMO is being retired in draft PR #71; the intended user-facing DEMO is broker-connected, but that replacement is not live until the PR is merged and deployed.
- The same EA binary and server protocol must support both modes through explicit account-mode policy and strict account binding. Do not fork the codebase or require a second REAL implementation after DEMO acceptance.
- REAL preparation, identity validation, telemetry, command serialization and lifecycle tests are included in the shared build now. REAL submission, modification and close remain hard-disabled until a separate release review and explicit per-account authorization.
- Support up to 15 independently managed DEMO scalping positions, subject to account, broker, strategy and risk limits. Fifteen is a ceiling, never a target or entitlement.
- Each scalping position has one full-position stop loss and one final take profit. No TP1/TP2/TP3 partial-close logic is used by the scalping strategy.
- This protocol does not authorize REAL trading, enable the Railway worker, provision a host, or deploy anything.

## Trust boundaries

1. Strategy/website services may propose a candidate and risk budget. They cannot call MT5 terminal APIs or possess terminal passwords.
2. The authenticated bridge owns the account-bound command queue and the durable command/audit ledger.
3. The MT5 EA is the only component allowed to submit a broker request. It independently revalidates the currently logged-in account, matching the command's explicit DEMO or REAL mode, exact broker server, terminal/broker connection, symbol, quote, trade permissions, volume rules, margin and risk.
4. The broker trade server is authoritative for accepted orders, fills, deals, protective stops and closes. HTTP acceptance is never proof of execution.
5. Every command and result is scoped to the configured account reference, exact numeric login, exact server string and the declared account mode. A DEMO command can never reach a REAL terminal, and a REAL command can never reach a DEMO terminal. Any mismatch fails closed.

## Command envelope

Every command is created server-side and contains:

- `protocolVersion`, immutable `commandId`, `idempotencyKey`, `accountRef`, `accountMode=DEMO or REAL`, exact `login` and `server`.
- `createdAt`, short `expiresAt`, monotonically increasing account-scoped `sequence`, `strategy`, `candidateId` and `completedCandleId`.
- Exact broker `symbol`, side, order type, requested volume, permitted deviation, SL and final TP.
- Risk budget, calculated worst-case stop risk, maximum spread, maximum quote age, maximum slippage, maximum positions and portfolio risk ceiling.
- A canonical payload digest and authenticated signature. The terminal verifies the signature using a per-account secret for that exact account mode; secrets are never committed or returned to browser code.

The command is immutable after signing. Any change to price, volume, SL/TP, account, expiry or risk limits creates a new command ID and signature. Reject unknown protocol versions, malformed fields, duplicate IDs with different payload digests, invalid signatures, expired commands, sequence replay and commands for another account.

**MQL5 signature-verification constraint:** the terminal's built-in `CryptEncode(CRYPT_HASH_SHA256, ...)` calculates an unkeyed SHA-256 hash; it is not an HMAC operation. The current Node envelope uses HMAC-SHA256. Do not pass a key to `CryptEncode` and assume that it verifies HMAC. A standalone HMAC-SHA256 primitive has now been added at `mt5/Include/YoungTigerHmac.mqh`, with a non-production conformance script at `mt5/Scripts/YoungTigerHmacConformance.mq5`. The include also provides strict hex decoding, a constant-time byte comparison helper and `YoungTigerVerifyHmacSha256`; the conformance script checks valid signatures and rejects a tampered MAC. It is not yet integrated into the EA, compiled in MetaEditor or accepted on a broker terminal. The envelope now includes `signedPayloadBase64`, a Base64 transport copy of the exact canonical signed bytes. The server verifies that the decoded bytes exactly match the canonical object. The EA can decode these bytes, verify HMAC over the exact bytes, and only then parse the signed JSON; it does not need to reproduce Node's key sorting or number serialization. The EA still needs an integrated parser that performs this order of operations. Cross-language test vectors must match Node's `createHmac` byte-for-byte. Until that is complete, the terminal must not acknowledge a command as verified or store it as trusted.

A fixed, non-production conformance vector for the future MQL5 verifier is:
- Key (UTF-8): `YoungTiger-MT5-HMAC-Test-Secret-2026`
- Message (exact UTF-8 bytes, no trailing newline): `{"accountMode":"DEMO","accountRef":"mt5-demo-1","action":"PREPARE","sequence":7}`
- Expected HMAC-SHA256 (lowercase hex): `a0f2be2e79cbcafd4d4d0e271255831d57136d9a61b8a6bc495d6880caf5b9f9`

The MQL5 conformance script also runs RFC 4231 test case 6 to exercise keys longer than SHA-256's 64-byte block:
- Key: 131 bytes, each `0xaa`
- Message: `Test Using Larger Than Block-Size Key - Hash Key First`
- Expected HMAC-SHA256: `60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54`

## Queue and delivery semantics

- Persist command state before making it available to the terminal. Use a durable database ledger; in-memory bridge state is not an execution ledger.
- Deliver commands at least once. The EA must be idempotent: it records command ID/digest before submission and asks the bridge for reconciliation after restart or uncertain outcome.
- States: `CREATED → QUEUED → CLAIMED → VALIDATING → SUBMITTING → ACCEPTED/PLACED → PARTIALLY_FILLED/FILLED`, with terminal states `REJECTED`, `CANCELLED`, `EXPIRED`; `UNKNOWN` requires reconciliation and must never be blindly retried.
- Claim/lease expiry permits another poller to recover a command, but not to submit it again until the EA/bridge has reconciled its client ID against broker orders, deals and positions.
- The bridge returns a request/correlation ID and server timestamp. The EA acknowledges each state transition with command ID, payload digest, retcode and broker identifiers.
- Duplicate delivery of the same command returns the recorded state. A reused idempotency key with a different payload is a hard conflict.

## EA pre-submit validation

Immediately before submission, the EA must:

1. Verify DEMO mode, exact login, exact server, account reference, active bridge authentication, valid signature, expiry, sequence and kill-switch state.
2. Require fresh terminal and broker connectivity, fresh quote and fresh symbol specification. Never use a website/Deriv/reference quote as the MT5 execution price.
3. Require the exact broker symbol (including suffix); reject implicit aliases and auto-substitution.
4. Check symbol trade mode and direction, terminal/MQL/account/expert trade permissions, market session and order type.
5. Use ask for BUY and bid for SELL. Enforce maximum spread in broker points and maximum quote age; reject crossed, stale or future-dated quotes.
6. Align SL and TP to trade tick size and validate side, stops level and freeze level against the latest quote. Attach both protective levels in the initial order request where the broker supports it. If the broker cannot accept the protective levels with the order, reject rather than leave an unprotected position.
7. Normalize volume downward to broker min/max/step. Never round upward. Recalculate stop risk from current broker tick size/value and account currency; require a verified USD conversion if the account is not USD. Verify free margin and margin level using a fresh terminal calculation.
8. Enforce per-position risk, aggregate open risk, daily loss, portfolio emergency state and maximum concurrent positions. A 15-position batch is 15 separately validated commands; any failed child remains failed without invalidating or duplicating successful children.
9. Confirm the completed-candle/candidate attempt has not already been consumed. One candidate may not create duplicate entries on repeated worker ticks.

## Fill and position reconciliation

- Submission acceptance is not a fill. Record broker retcode and order ticket, then poll/reconcile actual order and deal history.
- A fill record includes broker order/deal/ticket IDs, requested and filled volume, average fill price, timestamp, actual SL/TP, commission/swap where available, and slippage against the approved quote.
- Partial fills remain a live state; the EA must confirm that every filled volume has broker-side SL/TP. If protection is absent or rejected, immediately invoke the pre-authorized emergency protection path; if that cannot be confirmed, stop new entries and raise a critical alert.
- On timeout, terminal restart or bridge disconnect, mark state UNKNOWN and reconcile by command ID/client ID and broker history before any retry.
- Each position has its own lifecycle and close reason. One position's close/modify/rejection must not block unrelated positions.
- Close success is recorded only after the broker confirms the close deal and remaining volume. A close request that times out is UNKNOWN until reconciled.
- MANUAL positions are monitoring-only. Bot ownership requires both the reserved magic number and a matching platform command/order ledger record; magic number alone is insufficient.

## Portfolio and strategy controls

- Hard cap: 15 concurrent Young Tiger scalping positions on the verified DEMO account, further limited by broker/account limits.
- Apply the strategy's configured per-trade and aggregate risk budgets before queueing and re-check them at the terminal immediately before submission.
- Scalping uses a single SL and final TP; no partial target exits. Exit rules may close the entire position independently.
- Liquidity-sweep plus immediate displacement continuation is a candidate pattern, not a reason to bypass market-intelligence, spread, quote, risk or account gates.
- Unknown news/calendar coverage, missing independent directional evidence, stale feeds, uncertain account identity or unavailable risk data means WAIT/BLOCK, not a guessed CLEAR.
- Kill switch blocks all new entries. Existing positions retain broker-side SL/TP; close/modify management is separately permissioned and must be broker-confirmed.
- REAL uses the same command type and lifecycle schema, but the mode policy currently permits PREPARE only. SUBMIT, MODIFY and CLOSE are rejected for REAL at every boundary. REAL commands require a distinct account reference, login, server, credentials, risk ledger and authorization; they can never be routed to the DEMO terminal.

## API shape to implement later

- `POST /v1/accounts/{accountRef}/commands`: authenticated server-only enqueue; requires account mode, idempotency key and signed command.
- `GET /v1/terminal/commands?after={sequence}`: authenticated EA poll; returns only commands for the terminal's bound DEMO account.
- `POST /v1/terminal/commands/{commandId}/events`: authenticated, signed state/result event with payload digest and broker evidence.
- `GET /v1/accounts/{accountRef}/commands/{commandId}`: authoritative command state and reconciliation data.
- `GET /v1/accounts/{accountRef}/positions`: verified current positions and protective levels.
- Any future close/protection endpoint must carry expected ticket, symbol, side, volume, current SL/TP, account identity, reason and idempotency key; the EA re-reads the broker position before acting.

These routes are proposed only. They must not be added as success-shaped stubs or return simulated fills.

## Required tests before enabling even DEMO submission

- Signature tampering, wrong account/login/server, REAL mode, expired command, replayed sequence, duplicate ID, conflicting idempotency payload and malformed envelope.
- Queue persistence, lease expiry, duplicate delivery, EA restart, bridge restart and network timeout reconciliation.
- Broker accepted, rejected, market closed, requote, invalid stops, invalid volume, insufficient margin, partial fill, full fill, cancel and close.
- Broker-side SL/TP present at first fill; rejected/missing protection; protection modification and close confirmation.
- Quote stale/future/crossed, symbol suffix mismatch, trade-mode restriction, spread spike, tick-value change, volume-step change and margin change between queue and submit.
- 15 independent positions, 16th rejected, aggregate risk cap, concurrent commands, per-position exits and no cross-position lock leakage.
- Daily-loss lock, kill switch, manual-position isolation, DEMO/REAL isolation and unknown market-intelligence evidence.
- MQL5 compile in MetaEditor and end-to-end tests on a broker DEMO terminal. Node unit tests and Docker image builds do not compile MQL5 or prove broker execution.

## Release gates

1. Keep current telemetry bridge read-only and the kill switch active.
2. Implement durable command storage and signed protocol in an isolated test environment.
3. Compile EA with MetaEditor and validate protocol parsing/signature handling.
4. Connect only a dedicated MT5 DEMO terminal; verify login/server/symbol identity.
5. Run all negative and lifecycle tests above with zero REAL access.
6. Require a separate explicit user approval before enabling DEMO order submission or starting any worker/host.
7. REAL execution remains disabled in the shared implementation. After DEMO acceptance, the remaining REAL work is a separate security/risk review, independent REAL account enrollment and credential isolation, per-account explicit authorization, and a controlled REAL release switch—not a protocol rewrite or second EA build.

## One shared DEMO + REAL implementation track

The platform must not finish DEMO and then restart MT5 engineering from zero for REAL. Both modes are designed on the same versioned protocol, command envelope, durable ledger, terminal identity model, EA parser, broker reconciliation model, position lifecycle, audit events and test harness. The account mode is immutable on every command and is bound to the exact account reference, numeric login and broker server. DEMO and REAL records, credentials, queues, positions and risk state must remain isolated by account and mode.

Implementation order is deliberately parallel at the architecture level:

1. Build the shared mode-aware schema and command protocol once, including DEMO and REAL fixtures and account-isolation tests.
2. Keep the current release policy fail-closed: both modes may create non-executable PREPARE records, but neither may submit, modify or close broker orders yet. The current policy module (lib/mt5-account-mode-policy.js) exposes the same SHARED_MT5_V1 protocol track for both modes and hard-blocks all execution actions.
3. Complete and validate DEMO terminal integration first using the shared protocol, including MetaEditor compilation, broker DEMO tests and restart/reconciliation tests.
4. After DEMO acceptance, REAL should require only a separate release review, REAL account binding/credentials, independent risk limits and explicit per-account authorization—not a second protocol, queue, EA or lifecycle rewrite.
5. REAL remains blocked until that separate release is approved. No caller-supplied flag, account-mode change, or website setting may unlock it.

The shared protocol does not mean shared trading state: never reuse a DEMO command, idempotency key, login, terminal secret, position, balance, risk budget or authorization for REAL. Account-mode mismatch is a hard rejection at every boundary.


## Shared implementation rule: no DEMO-to-REAL rebuild

The shared implementation must be mode-parametric from the first commit:

- Target architecture for both modes: one versioned command schema, signing/canonicalization rules, durable queue, idempotency keys, terminal polling, event ledger, reconciliation logic, EA parser and per-position manager. These components are not all implemented yet; the current implementation status is listed below.
- Account mode is an immutable part of every command, signature, idempotency scope, database key and audit event. Account references, logins, broker servers, secrets and risk ledgers are never shared across modes.
- Tests must run the same protocol conformance suite against DEMO and REAL fixtures. REAL fixture tests validate identity, schema, serialization, rejection and isolation only; they must not submit a broker request.
- DEMO acceptance therefore validates the common transport and execution implementation. REAL activation later adds only the separate security approval, credentials, account-specific limits and explicit release authorization. If a broker-specific REAL constraint differs, represent it as configuration and validation—not a forked EA.
- No automatic promotion from DEMO success to REAL. Passing DEMO is necessary but never sufficient to unlock REAL.

## Durable command ledger foundation (implemented, not connected to a terminal)

The isolated Supabase migration 202611290002 creates one shared DEMO/REAL command ledger with mode-scoped account identity, numeric MT5 login, exact broker server, monotonically increasing account sequence, unique idempotency key, SHA-256 payload digest, signed-payload field, expiry, status and immutable non-authorized flag. RLS is enabled; browser roles have no table privileges. Only service_role may reserve an account sequence and prepare a command through the two SECURITY DEFINER RPCs.

The prepare RPC verifies the SHA-256 digest against PostgreSQL's canonical JSONB representation and checks that the payload's command ID, mode, account reference, login, server, sequence and idempotency key exactly match the ledger columns. It rejects expired envelopes, malformed digests, sequence reuse/out-of-order commands and an idempotency key reused with a different digest. A repeated identical request returns the original row. DEMO and REAL use separate account sequence spaces and separate idempotency scopes. The signature is stored as an opaque field only; cryptographic signature generation and verification are still required in the trusted service and EA before any future command delivery.

This is the durable PREPARED ledger only. No terminal claim/poll RPC, delivery lease, HTTP command route, EA order submission, modify/close path or signature-verification endpoint has been added. The database enforces execution_authorized=false. Both account modes can be prepared for protocol testing, but neither can trade. REAL remains locked.
