# MT5 command envelope and queue boundary

## Implemented in this branch

`lib/mt5-command-envelope.js` defines the shared `SHARED_MT5_V1` authenticated envelope for both MT5 DEMO and REAL account tracks. `lib/mt5-command-ledger-adapter.js` reserves per-account sequences and persists only verified PREPARE envelopes through the service-role RPCs.

- The only supported command action in this module is `PREPARE`. It is a signed, non-executable intent—not a broker order.
- The database migration persists the PREPARE envelope and a matching `PREPARED` audit event in one transaction. Both command rows and audit events reject UPDATE/DELETE; future lifecycle transitions require a separately reviewed append-only event API.
- Envelopes bind protocol version, command ID, idempotency key, account mode, account reference, exact numeric login, exact broker server, account-scoped sequence, creation/expiry timestamps and payload.
- Canonical JSON SHA-256 hashing and per-account HMAC-SHA256 signatures protect the exact payload. The envelope also carries `signedPayloadBase64`, a transport copy of the exact canonical signed bytes; the server verifies that its decoded bytes equal the canonical object before accepting the signature. The terminal can Base64-decode those bytes and verify HMAC without reimplementing Node's JSON key sorting/number serialization. Secrets must be at least 32 bytes; verification uses constant-time signature comparison.
- The database stores each prepared command as immutable evidence and records an append-only `PREPARED` audit event. Browser roles cannot read or mutate the ledger.
- Expiry is capped at 120 seconds. Expired, future-dated, malformed, tampered, cross-account and cross-mode envelopes fail closed.
- A duplicate command/idempotency key is acceptable only when the account binding and payload digest are identical.
- DEMO and REAL use the same envelope format. REAL remains `REAL_LOCKED`; this module does not grant submission rights.

## Delivery adapter added

`lib/mt5-command-delivery-adapter.js` is the service-side client for the migration's atomic claim and acknowledgement RPCs:

- Claims are scoped to the exact account mode, account reference, numeric login, broker server and terminal ID.
- Each returned envelope is re-verified server-side for HMAC signature, digest, expiry and terminal binding before it is handed to a caller.
- Lease metadata must be current and cannot extend beyond the signed command expiry.
- Acknowledgement requires an explicit terminal-local PREPARE-storage attestation and re-verifies the exact signed envelope. The resulting database event means local storage only, not broker acceptance, submission, fill or execution.
- DEMO and REAL share the same PREPARE transport. REAL remains hard-locked and no executable action is represented by this adapter.

The adapter is not yet wired to an authenticated HTTP polling route or the MT5 EA. The MQL5 helper now supports canonical Base64 decoding and HMAC verification, but it still needs integration into a parser that verifies the decoded signed bytes before extracting command fields, plus durable local command storage. The helper has not been compiled in MetaEditor. The existing bridge remains telemetry-only.

## Deliberate current limitation

The database now provides a durable, account-scoped preparation ledger with monotonic sequence allocation, idempotency checks, append-only PREPARED audit evidence, and an atomic at-least-once delivery lease for terminal-local storage. Service-role RPCs can claim a short lease for an exact account/login/server and acknowledge only the matching lease and payload digest. Lease expiry permits controlled redelivery, and an old terminal cannot acknowledge a superseded lease. This is still **not a complete terminal command queue**: there is no authenticated HTTP polling endpoint, EA command receiver, broker lifecycle transition API, or broker submission. Do not treat in-memory state, an HTTP acknowledgement, or successful signature verification as evidence of a broker order.

## Required durable queue before execution

The production queue must be persisted transactionally in the database before an EA can claim a command. At minimum it needs:

- Unique command ID and unique idempotency key scoped to account mode and account reference.
- Monotonic account-scoped sequence allocation under a database lock.
- Account-level advisory locking serializes first terminal binding, preventing concurrent requests from binding one account reference to different logins or broker servers.
- The persisted signature must match the signature embedded in the signed envelope; a mismatch is rejected before idempotency handling.
- Immutable signed payload and digest; state transitions stored as append-only audit events.
- Authenticated HTTP delivery endpoint that calls the service-only atomic claim RPC and returns only commands for the exact account mode, account reference, login and broker server.
- Atomic claim with a short lease, attempt counter and worker/terminal identity; the current database lease RPC is implemented, but the HTTP/EA delivery layer remains outstanding.
- At-least-once delivery with EA-side durable deduplication before any broker request.
- Lease recovery that always reconciles by client order ID against broker orders, deals and positions before considering any retry.
- `UNKNOWN` as a first-class state after timeout; never blind-resubmit.
- Explicit per-account credentials held only server-side and never shared between DEMO and REAL.

The queue schema and command-serving endpoints must be reviewed and tested before the read-only telemetry bridge is extended. The EA must remain telemetry-only until MetaEditor compilation, account binding, replay tests, broker-specific preflight and DEMO end-to-end acceptance are complete.

## Release gates

1. Shared protocol conformance tests pass for both DEMO and REAL fixtures.
2. DEMO queue, terminal identity, EA restart/reconciliation and broker lifecycle pass on a designated MT5 DEMO account.
3. REAL preparation and signature tests pass while every REAL submit/modify/close path remains blocked.
4. A separate REAL security review, isolated credentials, per-account risk limits and explicit authorization are completed before any REAL release.
5. DEMO acceptance never auto-promotes REAL. Both tracks remain in the same implementation; REAL requires release configuration and authorization, not a second codebase.
