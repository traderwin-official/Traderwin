# Extensible forex broker connections

Young Tiger FX separates the broker brand from the connection transport.

## Connection identity

Use a normalized adapter code as the connection's `provider`, for example:

| Broker brand | Transport | Example adapter code |
| --- | --- | --- |
| Exness | MT5 | `EXNESS_MT5` |
| FxPro | MT4 | `FXPRO_MT4` |
| JustMarkets | MT5 | `JUSTMARKETS_MT5` |
| FXpesa | MT5 | `FXPESA_MT5` |
| Any supported MT4/MT5 broker | MT4 or MT5 | `<BRAND>_MT4` / `<BRAND>_MT5` |

These are naming examples, not currently provisioned broker connections. The broker's actual server name, account type, instrument catalogue, contract sizes, volume limits, margin rules, commission and trading permissions must be discovered and verified for each account.

## Transport strategy

1. Prefer a hardened MT4/MT5 terminal bridge where the broker provides the relevant terminal. A single bridge implementation may serve multiple broker brands, but every broker server and account configuration needs its own compatibility verification.
2. Use an official broker API adapter where terminal connectivity is unavailable or an official API is the supported path.
3. Treat FIX as a distinct transport with its own session lifecycle, credentials, sequence handling, order state and reconciliation. Do not route FIX accounts through an MT4/MT5 adapter.
4. Never accept a brand name, user-entered server label or adapter code as proof of account ownership. The server must authenticate the account and verify the returned account identity.

## Required DEMO and REAL acceptance checks per broker/server

- Authenticated account identity and account mode are verified server-side.
- Quotes are fresh, timestamped and sourced from the connected account's supported feed.
- Symbol aliases map to the exact broker instrument; contract size, tick size/value, volume minimum/step/maximum, leverage and trading sessions are known.
- USD P&L conversion is independently verified; unknown conversion or contract metadata fails closed.
- Broker heartbeat, order submission, fill, cancel, partial close, full close and reconnect/reconciliation are tested in DEMO.
- Rate limits, API/terminal terms and account permissions are documented.
- Secrets remain server-side, encrypted, scoped to the least privilege, revocable and never exposed to browser code.

## Safety boundary

The additive migration `202611290001_extensible_broker_connections.sql` expands broker connection metadata and allows normalized provider codes. It does not create a terminal bridge, API client, quote feed or order executor. The adapter registry accepts explicitly registered adapter implementations only. For MT5 accounts, `createMt5BridgeAdapterRegistry` can construct multiple broker-scoped bridge instances from server-side configuration, sharing a transport implementation while keeping each broker code and account scope separate.

The current release forces all REAL read, close and open capabilities off in the broker registry. REAL account requests/discovery do not authorize monitoring or trading. Any future REAL capability requires a separate reviewed release, fresh account-bound authorization, explicit user confirmation, subscription validation and a clear kill switch.tch. REAL execution remains separately gated by subscription, broker verification, risk controls, testing and owner approval. A successful connection must never itself enable REAL trading. Production database migrations and deployment require explicit owner approval.


## Instrument mapping and MT4 contract

`createBrokerInstrumentMapper` resolves an instrument only when the normalized
broker code, exact broker server and canonical instrument all match a verified
mapping. Each mapping requires broker symbol, contract size, base/quote
currencies, digits, tick size, minimum volume and volume step. No fuzzy alias
fallback is allowed: `GOLD`, `XAUUSDm` and `frxXAUUSD` remain distinct
until an account-specific mapping proves their equivalence. The MT5 adapter
can consume this mapper and retains the broker's raw symbol alongside the
canonical symbol and verified metadata.

The MT4 contract in `lib/mt4-bridge-contract.js` validates both DEMO and REAL
account identity, fresh quote and heartbeat timestamps, kill-switch state,
position identity and verified USD P&L. The server-side HTTP client in
`lib/mt4-bridge-adapter.js` sends scoped, idempotent close requests to a
separately hosted bridge. REAL monitoring and close validation require
short-lived server-side authorization; live closes also require explicit
confirmation. The client is implemented, but no MT4 terminal host, broker
login or end-to-end order path is provisioned. See `docs/MT4_BRIDGE_CONTRACT.md`
for the expected bridge payload and end-to-end acceptance gates.


## Unified MT4/MT5 adapter registry

`createForexBrokerAdapterRegistryFromEnv` combines all explicitly configured
MT4 and MT5 bridge adapters into one broker-code registry. It reads the
per-transport broker-code allowlists and per-broker HTTPS URL/token secrets,
rejects duplicate adapter codes, and permits separately implemented official
API/FIX adapters to be injected by trusted server code. The registry does not
guess transport from a broker brand and never treats an unconfigured broker as
connected.


## Member broker setup requests

The dashboard exposes a broker-neutral setup request for any broker brand and
one of four connection transports: MT4, MT5, official API or FIX. The member
provides only the broker brand, transport, DEMO/REAL preference and optional
server label. The request API deliberately rejects additional fields, so it
does not accept broker passwords, API tokens, investor passwords or other
credentials from the browser.

The endpoint POST /api/brokers/request-connection authenticates the member with
the existing Supabase session and writes a REQUESTED row to
broker_connection_requests. Members can read only their own requests; only
the server service role can create or update them. Repeated requests for the
same broker adapter, account mode and server are idempotently reused.

A setup request is not a broker_connections record and never sets
connection_status=CONNECTED, verified_at, or trading permissions. An operator
must provision the correct bridge/API/FIX transport, verify the broker-returned
account identity and server, configure exact instrument and contract metadata,
and pass DEMO lifecycle tests before a separate trusted connection flow may
mark an account verified. REAL requests remain informational and cannot
authorize or execute live trades.

## Portfolio-monitor integration

The server-only `createSupabasePortfolioAdapters(db, { brokerRegistry })`
factory now resolves account snapshots and DEMO close requests through the
same normalized broker registry used by the MT4/MT5 bridge clients. The
monitoring caller supplies the exact authenticated account scope; an unknown
or unconfigured broker fails closed rather than falling back to a default
adapter. Custom snapshot/close adapters can still be injected by trusted
server code for separately validated transports.

For REAL read-only snapshots, the portfolio adapter loads the persisted
authorization, current `REAL_TRADING` subscription and exact broker/account
connection from Supabase. It rechecks the authorization expiry, subscription
identity and active dates, 24-hour connection freshness, and verified USD
valuation before restoring the short-lived authorization object for the
broker adapter. This read path does not submit orders. The portfolio profit
monitor still blocks automatic REAL closes because it has no trusted
per-action confirmation channel. REAL close execution remains unavailable
through this monitor.

The registry integration is application code only. A broker is not
operational until its bridge host, credentials, server identity, instrument
metadata, verified USD valuation, quote/heartbeat path and DEMO lifecycle
have been provisioned and tested. No environment secrets or database changes
are applied by this code change.


### Controlled broker-request review

The separate endpoint POST /api/brokers/review-connection-request allows an
operator to move a request among REVIEWING, NEEDS_BRIDGE and REJECTED. It
authenticates the caller with Supabase and requires their user UUID to appear
in the server-only BROKER_REQUEST_REVIEWER_IDS environment allowlist. An empty
or invalid allowlist fails closed. The endpoint cannot set CONNECTED, VERIFIED
or any trading-enabled state; it only records review status, reviewer identity,
timestamp and a short non-secret note. Terminal states cannot be reopened
through this endpoint. Configure reviewer UUIDs only after identifying the
intended trusted operator accounts; no reviewer IDs or credentials are
hardcoded in the repository.


## Authenticated broker account discovery endpoint — 2026-11-30

- Added `POST /api/brokers/discover-accounts`, requiring a valid Supabase bearer session.
- The browser supplies only a normalized broker adapter code and `DEMO` or `REAL` account mode. The server derives the user UUID from `auth.getUser()`; it never accepts a user ID, account reference, password or API secret from the browser.
- The server resolves only explicitly configured adapters from the server-side broker registry and asks the bridge for accounts scoped to that authenticated user and mode using a private POST /v1/accounts request body (not URL query parameters). The bridge must independently bind that UUID to the user's verified enrollment.
- The response is checked again for exact broker/mode identity, connected state, unique account references, server label and ISO currency before any account metadata is returned.
- Unknown/unprovisioned adapters return a conflict; malformed bridge responses fail closed. A successful discovery is not connection verification and does not enable trading or mutate broker connection records.
- Added unit tests for request normalization, unsupported fields, cross-broker/mode responses, duplicate accounts and malformed metadata, plus consolidated router coverage.
- The endpoint can discover accounts only after a matching MT4/MT5 bridge or explicitly allowlisted API/FIX gateway has actually been configured in server environment. API/FIX gateways use the common server-side HTTPS adapter and require a broker-owned gateway implementing the documented discovery and account-enrollment contract.


## Common official API and FIX gateway transport

The unified server registry now supports explicitly configured API and FIX
gateways in addition to MT4/MT5 terminal bridges. Configure
`BROKER_GATEWAY_CODES` as a comma-separated allowlist of normalized adapter
codes. For each code, set `<CODE>_GATEWAY_TRANSPORT` to `API` or `FIX`,
`<CODE>_GATEWAY_URL` to an HTTPS gateway URL, and
`<CODE>_GATEWAY_API_TOKEN` to a server-only token. Optional close/read flags
are false unless explicitly enabled. Invalid or incomplete configuration
fails closed; duplicate codes across transports are rejected.

The gateway is a server-side control plane for the broker's native API or FIX
session. It is responsible for native OAuth/signature handling, FIX session
management, broker permission checks, member-to-account enrollment, order
routing, idempotency and broker reconciliation. The browser never receives
gateway tokens or native broker credentials. Account discovery uses
`POST /v1/accounts` with the authenticated Supabase user UUID and DEMO/REAL
mode in the request body. Portfolio snapshots use
`GET /v1/accounts/{accountRef}/portfolio`; close requests use an
idempotent `POST /v1/accounts/{accountRef}/positions/{positionId}/close`.

The shared adapter validates exact top-level authenticated user, broker, account reference and mode (including empty portfolios), fresh portfolio timestamps, per-position member/mode/account identity and verified USD P&L.
DEMO and REAL remain separate. API/FIX close permissions default off, and
REAL reads/closes require separately configured server gates and an
account-bound authorization; REAL close additionally requires fresh per-action
confirmation and an inactive kill switch. Registering a gateway does not mean a broker is
connected or verified. The gateway must still pass broker-specific DEMO
account discovery, symbol/contract mapping, quote/heartbeat freshness, order
placement/fill/cancel/close, reconnect and reconciliation tests before any
DEMO close permission is enabled. REAL execution remains independently gated.


## REAL order-open adapter contract — 2026-11-30

The common API/FIX gateway adapter now exposes a server-only
`placeRealOrder` method for a future, explicitly provisioned live execution
route. It is deliberately separate from the website DEMO paper ledger.
REAL opening is disabled unless the exact broker code has
`<CODE>_ALLOW_REAL_OPEN=true`; this flag is false by default and has not been
enabled for any broker in this change.

Before a request can reach the gateway, the adapter requires:

- Exact authenticated user, broker, account reference and `REAL` mode scope.
- A supported side and order type, positive broker-native volume, exact symbol,
  stop-loss and take-profit on the correct side of the entry/reference price.
- A fresh (maximum five-second) expected quote for MARKET orders.
- A current account-bound REAL authorization with no more than 15 minutes
  remaining, explicit per-order confirmation, and an explicitly inactive kill
  switch.
- A server-issued risk approval with no more than 60 seconds remaining, bound
  to the exact user, broker,
  account, mode, symbol, side, volume and stop-loss, including a maximum USD
  loss and a risk percentage no greater than the platform's 2% ceiling.
- A bounded idempotency key and client order ID.

The gateway must echo the exact client order ID and REAL account mode and
return a broker order ID with a recognized accepted/pending/filled state.
A mismatched or ambiguous response is treated as an unresolved execution:
do not blindly retry; reconcile the broker's order state using the same
idempotency identity first. Broker-native stop-loss and take-profit placement,
margin/volume validation, slippage checks, partial-fill handling, cancellation,
and reconnect reconciliation remain responsibilities of the broker gateway.

This adapter method is an execution building block, not a live trading
endpoint. No browser route calls it yet, no broker's REAL-open flag is enabled,
and no actual order can be placed by this change. The route must be added only
after server-side account enrollment, instrument contract metadata, valuation,
risk sizing, kill-switch storage, and broker DEMO lifecycle verification are
complete. Never route a REAL request to the website paper ledger as a fallback.


## Account-wide DEMO/REAL dashboard behavior — 2026-11-30

The signed-in dashboard now reads the persisted `trader_profiles.account_mode`
and provides an explicit environment selector. Changing the selection saves
the mode through the authenticated account-preferences endpoint before
updating the dashboard. A REAL selection requires a separate risk
acknowledgement and is not treated as live-order authorization.

When REAL is selected, all controls explicitly marked DEMO-only are hidden:
the website paper terminal, DEMO bot setup form, DEMO scalping panel,
DEMO manual-trading shortcuts and illustrative practice sandbox. The REAL
workspace remains separate and links to verified broker-account setup,
read-only account valuation, REAL authorization and the independent REAL
strategy profile. Shared market analysis and education remain available.

The DEMO paper APIs independently verify `trader_profiles.account_mode`
and reject REAL accounts. Hiding a DEMO panel is only a user-interface
boundary; server-side mode checks remain the security boundary. The REAL
workspace does not fall back to a virtual balance or paper trade when a live
broker connection or execution adapter is unavailable.

The universal gateway now has a separately disabled-by-default REAL order-open
method. This is not yet wired to a public API route and no broker is enabled
for live order opening. The platform must not claim the REAL account is ready
for trading until account verification, contract metadata, broker-side
valuation, server risk sizing, emergency stop, order lifecycle and reconciliation
are all integrated and tested for that broker.


### Idempotent close response identity

For every close request, the gateway receives the exact expected position ID,
account mode, position source and clientCloseId (the same value as the HTTP
idempotency key). It must echo accepted=true, the same account mode, position
ID and client close ID, plus a recognized status (CLOSED, PENDING or REJECTED).
A response is considered closed only when both closed=true and status=CLOSED
are returned. Any missing or mismatched identity, or contradictory status, is
treated as ambiguous and requires a fresh broker-state reconciliation before
retrying; the platform must not infer success or issue a new close with a
different idempotency key.


## Authenticated broker capability discovery

The authenticated endpoint `GET /api/brokers/capabilities` returns the
server-configured adapter codes and their effective read/close/open capability
flags. It requires a valid Supabase bearer session and returns no gateway URLs,
tokens, bridge credentials or private account references. The endpoint reports
configuration, not member-account verification or broker connectivity.

The registry computes REAL-open capability only when both the adapter's
server-side `capabilities.openReal` flag is explicitly true and the adapter
implements `placeRealOrder`. MT4 and MT5 terminal bridge clients deliberately
advertise REAL-open as false. The common API/FIX gateway defaults it to false
and requires explicit server configuration to advertise it. Even an adapter
that advertises REAL-open is not sufficient to place an order: the separate
server-side execution flow must still validate the exact member/account,
persisted authorization, subscription, verified connection and valuation,
fresh quote, instrument metadata, risk approval, per-order confirmation,
idempotency and kill switch.

The capability endpoint does not execute orders and does not enable REAL
trading. Website DEMO remains a paper ledger and must not route to broker
order endpoints.
