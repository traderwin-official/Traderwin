# Traderwin MT5 bridge contract

## Why MT5 uses a bridge

MetaQuotes' official Python integration communicates with an installed MetaTrader 5 desktop terminal. It is not a browser SDK and cannot be loaded directly inside a Vercel serverless function. Traderwin therefore uses a separately hosted, authenticated bridge that runs beside a logged-in MT5 terminal. The bridge is responsible for terminal lifecycle, account identity verification, market quotes, positions, currency conversion and broker-side order requests.

## Implemented in Traderwin

- A server-only HTTPS client in `lib/mt5-bridge-adapter.js`, with optional server-environment configuration through `MT5_BRIDGE_URL` and `MT5_BRIDGE_API_TOKEN`.
- Account/mode identity checks before accepting portfolio data, with optional exact broker-company pinning through `MT5_EXPECTED_COMPANY`.
- Strictly verified USD-normalized P&L; unknown conversion blocks protection.
- Position source classification (`BOT` / `MANUAL`) supplied by the trusted bridge.
- Idempotency key on close requests.
- Shared broker-neutral snapshot validation and adapter registry.
- Unit tests for account mismatch, valuation failure, HTTPS, quote freshness, DEMO-only mode, default-disabled close requests and server-environment configuration.

## DEMO-only adapter safeguards

- The repository adapter now rejects REAL scopes, future-dated or stale snapshots, invalid quote-age declarations, unverified USD P&L, and malformed position identity/instrument data.
- Bridge close requests are disabled by default and require an explicit DEMO-only configuration flag; the adapter rejects REAL close requests even when that flag is enabled.
- Broker heartbeat state must include explicit connection/kill-switch booleans and a fresh timestamp. The server adapter independently caps accepted heartbeat age at 5 seconds, even if the bridge reports a more permissive limit.

## Exness MT5 DEMO onboarding

The bridge can be pinned to an Exness terminal without hard-coding one Exness server name (demo server names can vary by account/region):

- Set `MT5_EXPECTED_COMPANY=Exness Technologies Ltd` (case-insensitive exact match against the terminal's `ACCOUNT_COMPANY` heartbeat field).
- Set `MT5_EXPECTED_SERVER` to the exact server string shown in the Exness MT5 terminal for the specific DEMO account. Do not use a guessed or generic server alias.
- Set `MT5_EXPECTED_LOGIN` to that DEMO account's numeric login and assign a unique `MT5_EXPECTED_ACCOUNT_REF`.
- The EA already reports the terminal company and exact server; the bridge rejects a different company, server, login, account reference or account mode. Company pinning is optional for other MT5 brokers, but should be enabled for Exness.
- Exness symbol names and contract rules are read from that connected terminal; do not assume the gold symbol is exactly `XAUUSD` or strip a broker suffix. Select the exact symbol reported by Market Watch.
- Log in to Exness inside the user's own MT5 terminal. Traderwin must never collect or store the Exness master/investor password. Only non-secret account identity values (login, exact server/company and account reference) are needed for the bridge configuration.

This onboarding currently establishes verified DEMO telemetry only. The EA and service still have no order placement, modification or close endpoint. Successful Exness identification is not proof of trade execution readiness and does not unlock REAL.

## Current implementation status

The current `services/mt5-bridge` service is deliberately **read-only telemetry**. It accepts authenticated terminal heartbeat/snapshot posts and serves portfolio, symbol-specification and quote GET requests. It has no order placement, modify-protection or close endpoint. Its portfolio response reports the kill switch as active. Do not set `MT5_DEMO_CLOSE_ENABLED=true`; the adapter's close path is not supported by this service.

The EA reports a configured magic number as BOT and all other positions as MANUAL. This is a source hint, not a cryptographic ownership proof; the platform must reconcile it against its own trade ledger before ever granting management permission.

The MT5 terminal source has not yet been compiled in MetaEditor or connected to a live broker DEMO terminal. The Node bridge service is covered by HTTP integration tests and container-build checks, but this does not certify terminal connectivity or trading.

## Required bridge endpoints (future order-capable bridge)

- `GET /v1/accounts/{accountRef}/portfolio`
  - Must authenticate the account and return `accountRef`, `accountMode`, `connected`, `quoteSource`, `asOf`, `maxQuoteAgeMs`, `emergency`, and all open positions.
  - Each position must include `ticket`, `source`, `valuationStatus`, `unrealizedProfitUsd`, `accountRef`, `accountMode`, `symbol`, `direction`, and `volume`.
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
