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

The resulting authorization is stored in `real_trading_authorizations`, is bound to one user/broker/account, and expires after 15 minutes. The table is inaccessible to browser roles. A server-side adapter caller must load the row with trusted credentials and pass it through `restoreRealTradingAuthorization` before using it with MT4/MT5 adapters.

## Separate live-order controls

An active 15-minute authorization is not an order instruction and does not submit trades. Every REAL order or close must still pass the adapter's separate live-action confirmation, exact account identity, fresh quote/heartbeat, verified USD valuation, risk limits, subscription state, and emergency-stop checks. REAL read and close feature flags remain disabled by default.

## Rollout boundary

This is authorization infrastructure, not a live broker connection. It does not provision an MT4/MT5 terminal, broker credentials, broker API/FIX access, symbol mappings, or order execution. Do not set the release flag or environment gate until the broker-specific DEMO lifecycle, account reconciliation, risk controls, and REAL acceptance process have passed and the owner has approved the rollout.

The migration is additive and must be reviewed/applied separately. It has not been applied to production by this change.
