# Traderwin MT5 bridge contract

## Why MT5 uses a bridge

MetaQuotes' official Python integration communicates with an installed MetaTrader 5 desktop terminal. It is not a browser SDK and cannot be loaded directly inside a Vercel serverless function. Traderwin therefore uses a separately hosted, authenticated bridge that runs beside a logged-in MT5 terminal. The bridge is responsible for terminal lifecycle, account identity verification, market quotes, positions, currency conversion and broker-side order requests.

## Implemented in Traderwin

- A server-only HTTPS client in `lib/mt5-bridge-adapter.js`, with optional server-environment configuration through `MT5_BRIDGE_URL`, `MT5_BRIDGE_API_TOKEN` and optional `MT5_BRIDGE_BROKER_CODE`.
- Account/mode identity checks before accepting portfolio data.
- Strictly verified USD-normalized P&L; unknown conversion blocks protection.
- Position source classification (`BOT` / `MANUAL`) supplied by the trusted bridge.
- Exact per-position broker identity and unique ticket validation; duplicate or cross-broker positions are rejected.
- Idempotency key on close requests.
- Shared broker-neutral snapshot validation and adapter registry.
- Unit tests for account mismatch, valuation failure, HTTPS, quote freshness, DEMO-only mode, default-disabled close requests and server-environment configuration.

## DEMO-only adapter safeguards

- The repository adapter now rejects REAL scopes, future-dated or stale snapshots, invalid quote-age declarations, unverified USD P&L, and malformed position identity/instrument data.
- Bridge close requests are disabled by default and require an explicit DEMO-only configuration flag; the adapter rejects REAL close requests even when that flag is enabled.
- Broker heartbeat state must include explicit connection/kill-switch booleans and a fresh timestamp. The server adapter independently caps accepted heartbeat age at 5 seconds, even if the bridge reports a more permissive limit.

## Required bridge endpoints

- `GET /v1/accounts/{accountRef}/portfolio`
  - Must authenticate the account and return the exact `userId`, `broker`, `accountRef`, `accountMode`, `connected`, `quoteSource`, `asOf`, `maxQuoteAgeMs`, `emergency`, and all open positions. The user/account identity fields are mandatory even when `positions` is empty.
  - Each position must include `ticket`, `broker`, `source`, `valuationStatus`, `unrealizedProfitUsd`, `accountRef`, `accountMode`, `symbol`, `direction`, and `volume`. The `broker` must exactly match the configured adapter code, and every ticket must be unique within the snapshot.
  - Only return `valuationStatus: VERIFIED` when the terminal's account-currency profit and a fresh, verified currency conversion produce USD P&L. Never guess contract size or FX conversion.
- `POST /v1/accounts/{accountRef}/positions/{ticket}/close`
  - Require the idempotency header, verify account and mode again, confirm the current position still matches the ticket and expected source, and return the broker's actual execution result.
  - Never interpret an accepted request as a confirmed close unless the terminal/trade server confirms it.

## Security and rollout

- Keep `MT5_BRIDGE_URL` and `MT5_BRIDGE_API_TOKEN` in server-side environment variables only. Never expose either in dashboard JavaScript or logs.
- Bridge must use TLS, per-account authorization, request authentication, replay/idempotency protection, rate limits, audit logs and strict outbound network controls.
- Do not store the user's MT5 master password in Traderwin. Prefer the user's local terminal login or a dedicated, secured terminal host.
- Start with DEMO account verification and read-only snapshots. Enable close requests only after end-to-end demo tests, user permission checks and broker-side confirmation.
- REAL execution remains disabled until separate subscription, broker verification, risk acknowledgement and explicit real-trading authorization gates pass.
- A bridge outage or stale quote blocks new actions. Existing server-side broker SL/TP remains the primary protection; Traderwin's trailing monitor is supplementary and cannot guarantee a close during terminal, network or broker outages.

## Not yet operational

The bridge host/terminal, MT5 account verification flow, API credentials, server environment, and end-to-end DEMO tests still need to be provisioned. The repository adapter is a tested client boundary only; it does not create or connect an MT5 terminal. This repository client is an integration component, not proof of a connected or trading MT5 account.


## Multi-broker compatibility model

The adapter registry accepts explicitly configured normalized broker codes rather
than maintaining a closed list of broker brands. This is an extension point, not
automatic universal broker connectivity.

- Use a transport code such as `EXNESS_MT5`, `FXPRO_MT4` or
  `JUSTMARKETS_MT5` for a separately verified adapter instance. Keep the
  broker's display name, server name and account reference as connection
  metadata; never infer them from a user-entered brand label.
- Prefer the MT4/MT5 terminal bridge when a broker offers the relevant terminal.
  A terminal bridge can cover multiple broker brands, but each broker server,
  account type, symbol mapping, contract specification and execution behavior
  still needs a DEMO compatibility test.
- Use a dedicated adapter for a broker's official API when terminal access is
  unavailable or the API provides stronger supported account/order access.
  FIX/API connectivity is a separate transport and must not be simulated by an
  MT4/MT5 adapter.
- Do not mark a brand as connected merely because its name is selectable.
  Connection status requires authenticated account identity, fresh quotes,
  broker heartbeat, verified instrument metadata and a successful DEMO
  read-only portfolio check.
- USD P&L must be independently verified. Unknown contract sizes, missing
  conversion rates, stale quotes, mismatched account identity or missing
  heartbeat must fail closed.
- Keep all new adapters DEMO/read-only by default. Close requests require
  idempotency, server-side permission checks and confirmed broker execution.
  REAL orders remain locked behind separate authorization and testing.

The current implementation change makes the shared validation and registry
extensible for additional explicitly registered adapter codes. It does not add
FxPro, Exness, JustMarkets, MT4 or other broker connections by itself; each
transport adapter and its account-specific DEMO verification remain separate
implementation and provisioning work.


## Account modes

The MT5 adapter supports both DEMO and REAL portfolio snapshots. DEMO close
requests remain disabled by default until end-to-end DEMO acceptance. REAL
monitoring additionally requires `MT5_REAL_READ_ENABLED=true` and a short-lived
server-side authorization bound to the user, broker and account. REAL closes
require `MT5_REAL_CLOSE_ENABLED=true`, fresh authorization, explicit live
action confirmation and a clear kill-switch state. Both REAL flags default
off. The bridge must independently enforce account mode and ticket ownership.
These gates do not replace subscription checks, risk limits, testing or the
platform's explicit REAL-trading authorization workflow.


## Multi-broker server environment registry

The server can build a broker-isolated MT5 registry with
`createMt5BridgeAdapterRegistryFromEnv`. Set
`MT5_BRIDGE_BROKER_CODES=EXNESS_MT5,JUSTMARKETS_MT5`, then provision
`EXNESS_MT5_BRIDGE_URL`, `EXNESS_MT5_BRIDGE_API_TOKEN`,
`JUSTMARKETS_MT5_BRIDGE_URL` and `JUSTMARKETS_MT5_BRIDGE_API_TOKEN` as
server-only secrets. Optional per-broker switches are
`<CODE>_DEMO_CLOSE_ENABLED`, `<CODE>_REAL_READ_ENABLED` and
`<CODE>_REAL_CLOSE_ENABLED`; they default to false. An incomplete configured
broker causes registry creation to fail rather than silently falling back to
another broker. This creates adapter instances only: it does not provision the
bridge host, terminal, broker login, account discovery or order execution.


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
