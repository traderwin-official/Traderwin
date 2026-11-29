# Extensible forex broker connections

Young Tiger FX separates the broker brand from the connection transport.

## Connection identity

Use a normalized adapter code as the connection's `provider`, for example:

| Broker brand | Transport | Example adapter code |
| --- | --- | --- |
| Exness | MT5 | `EXNESS_MT5` |
| FxPro | MT4 | `FXPRO_MT4` |
| JustMarkets | MT5 | `JUSTMARKETS_MT5` |
| Any supported MT4/MT5 broker | MT4 or MT5 | `<BRAND>_MT4` / `<BRAND>_MT5` |

These are naming examples, not currently provisioned broker connections. The broker's actual server name, account type, instrument catalogue, contract sizes, volume limits, margin rules, commission and trading permissions must be discovered and verified for each account.

## Transport strategy

1. Prefer a hardened MT4/MT5 terminal bridge where the broker provides the relevant terminal. A single bridge implementation may serve multiple broker brands, but every broker server and account configuration needs its own compatibility verification.
2. Use an official broker API adapter where terminal connectivity is unavailable or an official API is the supported path.
3. Treat FIX as a distinct transport with its own session lifecycle, credentials, sequence handling, order state and reconciliation. Do not route FIX accounts through an MT4/MT5 adapter.
4. Never accept a brand name, user-entered server label or adapter code as proof of account ownership. The server must authenticate the account and verify the returned account identity.

## Required DEMO acceptance checks per broker/server

- Authenticated account identity and account mode are verified server-side.
- Quotes are fresh, timestamped and sourced from the connected account's supported feed.
- Symbol aliases map to the exact broker instrument; contract size, tick size/value, volume minimum/step/maximum, leverage and trading sessions are known.
- USD P&L conversion is independently verified; unknown conversion or contract metadata fails closed.
- Broker heartbeat, order submission, fill, cancel, partial close, full close and reconnect/reconciliation are tested in DEMO.
- Rate limits, API/terminal terms and account permissions are documented.
- Secrets remain server-side, encrypted, scoped to the least privilege, revocable and never exposed to browser code.

## Safety boundary

The additive migration `202611290001_extensible_broker_connections.sql` expands broker connection metadata and allows normalized provider codes. It does not create a terminal bridge, API client, quote feed or order executor. The adapter registry accepts explicitly registered adapter implementations only. For MT5 accounts, `createMt5BridgeAdapterRegistry` can construct multiple broker-scoped bridge instances from server-side configuration, sharing a transport implementation while keeping each broker code and account scope separate.

All new integrations start DEMO/read-only. REAL account selection, monitoring and order execution remain separately gated. A successful connection must never itself enable REAL trading. Production database migrations and deployment require explicit owner approval.
