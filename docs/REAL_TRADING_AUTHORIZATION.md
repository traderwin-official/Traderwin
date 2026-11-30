# REAL Trading Authorization Contract

Young Tiger FX supports both DEMO and REAL account modes. DEMO remains available for paper trading. REAL mode is a protected capability and is not unlocked by selecting REAL in the account menu.

## Server-side authorization sequence

The server-only `POST /api/real/authorization` endpoint supports:

- `AUTHORIZE`: creates a 15-minute authorization after all checks pass.
- `STATUS`: reports whether a current authorization exists for the exact account.
- `REVOKE`: revokes the account's current authorization.

An AUTHORIZE request requires an authenticated Supabase bearer token and an explicit user confirmation field:

```json
{
  "action": "AUTHORIZE",
  "broker": "EXNESS_MT5",
  "accountRef": "the-verified-real-account-id",
  "confirmLiveTrading": true
}
```

The endpoint does not accept or trust client-supplied profile, subscription, connection-verification, or authorization timestamps. It loads those records using the service-role client and checks:

1. The independent environment gate `REAL_TRADING_AUTHORIZATION_ENABLED=true`.
2. The authenticated user's profile is in REAL mode.
3. The server-controlled `trader_profiles.real_trading_enabled` release flag is true.
4. A trusted server-side risk acknowledgement timestamp exists.
5. The user's `REAL_TRADING` subscription is ACTIVE and within its start/end dates (the same entitlement used by the platform subscription-status endpoint).
6. The exact broker/account pair is a CONNECTED REAL broker connection, verified within the previous 24 hours.
7. The request includes explicit confirmation.

The resulting authorization is stored in `real_trading_authorizations`, is bound to one user/broker/account, and expires after 15 minutes. The table is inaccessible to browser roles. The authorization STATUS endpoint and server-side portfolio adapter both reload that exact authorization row and recheck the current REAL_TRADING subscription, the exact broker/account connection's 24-hour verification freshness, and its verified USD-valuation capability. A previously issued authorization therefore cannot continue to appear active or keep portfolio actions enabled after its subscription lapses, broker connection becomes stale, or valuation verification is withdrawn.

## Verified Deriv REAL account registration

After Deriv OAuth, the account picker can register a REAL account separately from the DEMO account. OAuth discovery can complete when a user has an active REAL account but no DEMO account; the DEMO readiness flag remains false in that case, so DEMO trading is not accidentally enabled. `POST /api/deriv/select-real-account` re-authenticates the user, decrypts the server-stored Deriv token, refreshes the account list directly from Deriv, and only records an exact active account returned as type `real`. It stores connection metadata with `liveOrdersEnabled=false` and `liveValuationVerified=false`. This is account ownership/discovery verification only.

The REAL authorization service deliberately refuses to issue authorization until the connection record also has a server-verified live valuation capability. USD accounts require verified USD valuation; non-USD accounts need an explicit verified USD-conversion capability. Account discovery alone is not sufficient. The current Deriv DEMO snapshot path is not reused as proof of REAL valuation.

## Separate live-order controls

An active 15-minute authorization is not an order instruction and does not submit trades. Every REAL order or close must still pass the adapter's separate live-action confirmation, exact account identity, fresh quote/heartbeat, verified USD valuation, risk limits, subscription state, and emergency-stop checks. The current automated portfolio-profit monitor is deliberately read-only for REAL accounts: even when its account authorization check passes, it blocks a close with `REAL_CLOSE_REQUIRES_PER_ACTION_CONFIRMATION` because it does not yet have a trusted per-action confirmation channel. It never treats a standing 15-minute authorization as consent to future automatic closes. REAL read and close feature flags remain disabled by default.

## Rollout boundary

This is authorization infrastructure, not a live broker connection. It does not provision an MT4/MT5 terminal, broker credentials, broker API/FIX access, symbol mappings, or order execution. Do not set the release flag or environment gate until the broker-specific DEMO lifecycle, account reconciliation, risk controls, and REAL acceptance process have passed and the owner has approved the rollout.

The migration is additive and must be reviewed/applied separately. It has not been applied to production by this change.


## Read-only Deriv REAL valuation

The dashboard exposes a **Refresh read-only valuation** action for a selected Deriv REAL account. The authenticated endpoint is `GET /api/deriv/real-account-snapshot?account_id=...`; it is scoped to the exact registered account ID. It re-verifies the selected active REAL
account with Deriv, requests an account-specific OTP, and connects only to
Deriv's documented REAL WebSocket endpoint. It obtains balance, open portfolio,
and per-contract valuations through the authenticated account session. It
checks account identity, same-currency consistency, timestamps, and open
contract IDs before returning the snapshot.

This is a read-only **Deriv options-account** verification step: the
endpoint uses Deriv's `/trading/v1/options` account and WebSocket resources.
It records `realPortfolioReadVerified` and, when denominated in USD, the
options-specific `realOptionsValuationVerified` capability. It deliberately
never sets the generic `liveValuationVerified` or `verifiedUsdValuation`
capabilities: options contract valuation is not proof of forex/CFD account
valuation and must not unlock the platform's generic REAL trading gate.
Non-USD options accounts also remain unverified for USD valuation until a
trusted, timestamped conversion source is implemented. `liveOrdersEnabled`
remains false regardless of the snapshot result. This endpoint does not create
a REAL trading authorization or submit, close, or modify orders.
