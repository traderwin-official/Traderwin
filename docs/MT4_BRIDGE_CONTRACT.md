# MT4 bridge contract (DEMO-first; REAL disabled)

## Status

This is a protocol and validation contract, not a claim that an MT4 terminal,
broker account, bridge host, or broker connection has been provisioned. The
current implementation validates payloads and close requests only. No MT4
orders are sent by this repository through this contract.

## Deployment boundary

MT4 terminals are hosted outside Vercel, typically on a secured Windows host
running the broker's terminal and a separately maintained bridge service.
Vercel/serverless functions call that bridge over HTTPS. Credentials and bridge
tokens stay in server-side environment variables or a secret manager. Never
accept terminal credentials, bridge URLs, API tokens, or arbitrary broker
server names from browser requests.

Each configured adapter must use a normalized broker code ending in `_MT4`
(e.g. `FXPRO_MT4`, `EXNESS_MT4`) and an exact account reference. Those codes
are identifiers, not evidence that a brand is connected or supported.

## Portfolio endpoint contract

`GET /v1/accounts/{accountRef}/portfolio` returns JSON with:

- `userId` (the exact authenticated Supabase user UUID), `broker`, `accountRef`, `accountMode: "DEMO" | "REAL"`, `connected: true`
- `quoteSource`, ISO-8601 `asOf`, positive `maxQuoteAgeMs`
- `emergency.marketDataConnected`, `brokerConnected`,
  `killSwitchActive`, `brokerHeartbeatAsOf`
- `positions[]` containing `ticket`, `broker`, `accountRef`,
  `accountMode`, `source: "BOT" | "MANUAL"`, `symbol`,
  `direction: "BUY" | "SELL"`, positive `volume`,
  `unrealizedProfitUsd`, and `valuationStatus: "VERIFIED"`. REAL positions also require `liveValuationVerified: true`

The server validates broker/account identity, freshness of both quote and
heartbeat timestamps, kill-switch state, position identity and verified USD
valuation. Every position ticket must be unique within the snapshot; duplicate
tickets are rejected to prevent double-counted exposure or ambiguous close
requests. A bridge must not label a conversion VERIFIED unless it has an
auditable conversion source and timestamp. Unknown contract sizes or currency
conversions must fail closed.

## REAL account authorization

REAL portfolio monitoring requires a trusted server-side authorization object
bound to the user ID, normalized broker code and exact account reference. It
must indicate user confirmation and verified broker connection, and contain
an authorization time and expiry no more than 15 minutes later. This object is
created by the authenticated server workflow; browser-supplied flags or the
bridge's own response cannot grant REAL authorization.

REAL close requests additionally require explicit live-action confirmation in
the server workflow, a fresh authorization, and a clear kill-switch state.
The bridge must independently re-check account mode, ticket ownership and
current account state. Authorization does not bypass subscription, broker
connection, risk limits, or the platform's separate REAL trading gate.

## Close endpoint contract

`POST /v1/accounts/{accountRef}/positions/{ticket}/close` requires an
`Idempotency-Key` header and a body containing `accountMode: "DEMO"`,
`reason`, and `expectedPositionSource`. The bridge must re-check the account,
ticket, source and current position state immediately before closing. Repeated
requests with the same idempotency key must not create duplicate close actions.

## Mandatory acceptance gates before enabling DEMO closes

1. Dedicated least-privilege bridge token; HTTPS and host firewall allowlist.
2. Authenticated account/server identity and exact ticket ownership.
3. Quote timestamp and broker heartbeat freshness checks under load.
4. Verified USD valuation and explicit instrument contract metadata.
5. Idempotent close behavior, partial-fill/requote/error handling and audit log.
6. Kill switch, disconnect handling, retry limits and reconciliation after timeout.
7. End-to-end DEMO tests against each supported broker server.
8. Independent review of logs, secret handling and failure behavior.

Both DEMO and REAL account modes are represented. REAL monitoring and execution remain disabled by default and can only proceed through separate verified authorization and owner-controlled rollout gates. A broker brand or adapter code must never bypass the account-mode gate.


## Server-side MT4 bridge client and registry

`createMt4BridgeAdapter` is the server-side HTTPS client for a separately
hosted MT4 terminal bridge. It validates account-scoped snapshots through the
MT4 contract before returning positions, enforces freshness and USD valuation,
and sends idempotent close requests only when the corresponding mode-specific
server switches permit them. DEMO closes, REAL reads and REAL closes each have
independent opt-in switches and default to disabled.

`createMt4BridgeAdapterRegistryFromEnv` accepts a comma-separated
`MT4_BRIDGE_BROKER_CODES` allowlist, such as `FXPRO_MT4`, with per-broker
`<CODE>_BRIDGE_URL` and `<CODE>_BRIDGE_API_TOKEN` secrets. Missing credentials
fail the registry closed. This supplies the application-side transport client;
it does not deploy or configure a Windows terminal, broker login, bridge host,
or broker-specific account.


## Authenticated-user account discovery

The adapter exposes `discoverAccounts({ userId, accountMode })` through
`POST /v1/accounts`. The request body contains `userId` and
`accountMode: "DEMO" | "REAL"`; the user UUID is deliberately kept out of URL
query strings and access logs. The caller must be the server-side application
after validating the member's Supabase bearer token. The bridge must bind the
user ID to an independently verified enrollment and return only accounts
that user is permitted to see; it must not trust a browser-supplied identity or
allow a member to enumerate other users' accounts.

The response must include the exact broker adapter code, the same userId, and
an accounts array. Every account must include a unique accountRef, matching
accountMode, connected: true, exact serverName, and a three-letter ISO currency
code. The adapter rejects cross-user responses, cross-broker responses,
duplicate references, disconnected accounts and malformed metadata. The
discovery result is not a verified trading connection: portfolio freshness,
symbol/contract mapping, valuation and DEMO lifecycle tests remain separate
mandatory checks. Discovery never enables order actions.
