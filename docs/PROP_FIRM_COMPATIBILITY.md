# Prop-firm account compatibility inside Young Tiger FX

**Product boundary:** Prop-firm support is a capability of the existing Young Tiger FX platform. There is no separate Young Tiger Prop Desk application or separate Young Tiger prop-firm business in this release.

A prop firm is an account programme and rule set, not a broker transport. The member's actual trading account still connects through its broker/server using an explicitly provisioned MT4, MT5, official API or FIX adapter. The same Young Tiger FX dashboard, account controls, strategies and risk services should manage ordinary broker accounts and supported prop-firm accounts.

## Existing foundation

- `lib/forex-broker-registry.js` registers only explicitly configured MT4/MT5 bridge adapters and trusted API/FIX gateway adapters.
- `handlers/brokers/request-connection.js` records a member's non-secret setup request. A request is not a verified connection.
- `handlers/brokers/discover-accounts.js` discovers accounts through a configured server-side adapter and authenticated member scope.
- `lib/prop-firm-policy.js` normalizes programme-specific risk rules and evaluates a proposed trade against a fresh, verified account snapshot.
- `lib/prop-firm-order-preflight.js` resolves the exact configured broker adapter, fetches a server-side account snapshot and passes only its account-bound prop-firm risk metrics to the policy evaluator. Missing adapters, failed snapshots, mismatched account/firm identity or unverified risk metrics fail closed.
- `lib/prop-firm-evaluation.js` contains a pure challenge-evaluation function for future progress tracking; it does not create a separate challenge product or grant execution rights.

Broker brands (FxPro, Exness, JustMarkets and others) are not hard-coded as supported merely because the member can type their names. Each brand/server needs a real bridge or official API, verified account identity, instrument metadata, valuation and DEMO lifecycle tests.

## Broker bridge telemetry contract

For a prop-firm account, the trusted MT4/MT5/API/FIX bridge must include a `propFirmRisk` object in its authenticated portfolio response:

- `verified: true`, `userId`, `broker`, `accountRef`, and `accountMode` must match the exact authenticated account scope.
- `dailyDrawdownPct`, `overallDrawdownPct`, and `openRiskPct` are finite percentages from 0 to 100.
- `openPositions` is a non-negative integer.
- `asOf` is a timestamp and `maxAgeMs` is a positive freshness limit capped at 60 seconds.

MT4, MT5 and API/FIX gateway adapters now validate and expose this optional telemetry. Ordinary broker snapshots remain compatible when the field is absent; the prop-firm preflight rejects its absence. The bridge must calculate these figures from authoritative account state, not browser inputs or estimates. Each deployed bridge service must implement this contract before that broker can pass prop-firm preflight.

## Rule profiles

No firm-specific limits are hard-coded. Rules vary by programme, account size, evaluation/funded stage, agreement revision and sometimes the member's purchase date. A profile must be transcribed from the member's current firm dashboard and written terms, reviewed, and versioned before it can be trusted.

The policy gate checks:
- Account mode and a verified, fresh server-side account state.
- Daily and overall drawdown percentages with explicit loss-basis labels.
- Per-trade and aggregate open-risk limits and maximum concurrent positions.
- Whether EAs, scalping, restricted-news trading and weekend holding are allowed.
- Unknown policy, missing rule flags, unverified account snapshots, stale/future-dated snapshots and mismatched account modes fail closed.

The policy evaluator and broker-backed preflight helper are tested reusable modules, but the helper is not yet wired into an order-execution route. In the current API router, broker endpoints cover connection requests, reviewer workflow and account discovery; there is not yet a generic MT4/MT5/API/FIX order-submission endpoint. The existing manual DEMO pending-batch route is paper-only and is not a broker order route. The currently deployed bridge services also do not yet guarantee the required `propFirmRisk` block. Until a trusted policy-profile store, all relevant execution paths, bridge telemetry and end-to-end DEMO lifecycle tests exist, this must not be described as active funded-account protection. Account discovery alone is not connection verification or trading readiness. It does not automatically read or interpret a firm's website or agreement.

## Required integration before enabling a prop-firm account

1. Member chooses the firm, exact programme/stage, broker/server and transport in the existing Young Tiger FX account workflow.
2. Member enters non-secret rule details and confirms the current agreement revision; broker credentials remain in the trusted broker connection flow.
3. A trusted server-side review verifies and versions the policy against the current firm rules. Browser-submitted limits are never authoritative.
4. Connect and verify the exact evaluation/funded account identity, account mode, currency, symbol/contract metadata, quote freshness and risk valuation.
5. Run DEMO lifecycle tests for entry, fill, cancel, close, reconnect and reconciliation.
6. Call the policy gate immediately before every supported order, using a fresh server-side account snapshot; repeat checks when orders or positions change.
7. Keep REAL trading behind existing subscription, account verification, risk acknowledgement, explicit live authorization and owner-release gates. A prop-firm connection never unlocks REAL execution by itself.

## Firm-specific restrictions

Current terms may restrict EAs, latency-sensitive scalping, copy trading, news trading, weekend holding, minimum trading days, consistency, lot sizes, prohibited strategies or payout eligibility. These are not interchangeable across firms or programmes. Unknown restrictions block the affected strategy by default. Do not claim that a firm permits a particular bot or scalping method without checking its current written rules.

The current policy module does not yet model profit targets, minimum trading days, consistency formulas, news blackout schedules, inactivity deadlines, payout conditions or firm-specific prohibited-strategy definitions. Add these only with an explicit, versioned rule specification and tests.

## Release and safety boundary

- One product only: Young Tiger FX.
- No separate Prop Desk app, deployment, database or payment flow.
- No prop-firm account is connected or certified by this code change.
- No credentials are collected in browser forms or localStorage.
- REAL execution remains locked until all ordinary REAL gates and prop-firm-specific checks pass.
- No profit, challenge pass, funded account or payout is promised.
- Production migrations and deployment require explicit owner approval.


## Account-profile persistence foundation

Migration `202611300004_prop_firm_account_profiles.sql` adds one account-scoped profile per user/broker account/mode/firm/program. It stores the program stage, rule JSON, source URL and terms version, plus reviewer identity and timestamp. Authenticated members can read only their own profile status; they cannot insert, update, or mark a profile verified through direct table access. Server-side handlers using the service role must authenticate the member, validate the rules with `normalizePropFirmPolicy`, and create a PENDING profile. Only a separately authorized reviewer workflow may transition it to VERIFIED, REJECTED or SUSPENDED. A verified profile must be revalidated against the latest source terms and exact broker account identity before any order preflight.

This migration is a schema foundation only. It has not been applied to Supabase, and there is not yet a member submission or reviewer API route for these profiles. It does not enable prop-firm trading or certify any firm/account.
