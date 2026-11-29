# MT4 bridge contract (DEMO-only specification)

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

- `broker`, `accountRef`, `accountMode: "DEMO"`, `connected: true`
- `quoteSource`, ISO-8601 `asOf`, positive `maxQuoteAgeMs`
- `emergency.marketDataConnected`, `brokerConnected`,
  `killSwitchActive`, `brokerHeartbeatAsOf`
- `positions[]` containing `ticket`, `broker`, `accountRef`,
  `accountMode`, `source: "BOT" | "MANUAL"`, `symbol`,
  `direction: "BUY" | "SELL"`, positive `volume`,
  `unrealizedProfitUsd`, and `valuationStatus: "VERIFIED"`

The server validates broker/account identity, freshness of both quote and
heartbeat timestamps, kill-switch state, position identity and verified USD
valuation. A bridge must not label a conversion VERIFIED unless it has an
auditable conversion source and timestamp. Unknown contract sizes or currency
conversions must fail closed.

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

REAL mode remains unsupported by this contract and must remain locked. A broker
brand or adapter code must never bypass the account-mode gate.
