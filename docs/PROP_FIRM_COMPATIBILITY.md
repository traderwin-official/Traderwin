# Prop-firm account compatibility inside Young Tiger FX

**Product boundary:** Prop-firm support is a capability of the existing Young Tiger FX platform. There is no separate Young Tiger Prop Desk application or separate Young Tiger prop-firm business in this release.

A prop firm is an account programme and rule set, not a broker transport. The member's actual trading account still connects through its broker/server using an explicitly provisioned MT4, MT5, official API or FIX adapter. The same Young Tiger FX dashboard, account controls, strategies and risk services should manage ordinary broker accounts and supported prop-firm accounts.

## Existing foundation

- `lib/forex-broker-registry.js` registers only explicitly configured MT4/MT5 bridge adapters and trusted API/FIX gateway adapters.
- `handlers/brokers/request-connection.js` records a member's non-secret setup request. A request is not a verified connection.
- `handlers/brokers/discover-accounts.js` discovers accounts through a configured server-side adapter and authenticated member scope.
- `lib/prop-firm-policy.js` normalizes programme-specific risk rules and evaluates a proposed trade against a fresh, verified account snapshot.
- `lib/prop-firm-order-preflight.js` resolves the exact configured broker adapter, fetches a server-side account snapshot and passes only its account-bound prop-firm risk metrics to the policy evaluator. Missing adapters, failed snapshots, mismatched account/firm identity or unverified risk metrics fail closed.
- `lib/verified-prop-firm-order-preflight.js` is the trusted entry point for execution services: it loads a `VERIFIED` profile from Supabase using the exact authenticated user, broker, account reference, mode, firm, programme and account stage, validates reviewer/source metadata and stored rules, then invokes the broker-snapshot preflight. It accepts no caller-supplied policy object. The lower-level pure helper remains useful for unit tests, but execution services must use the verified-profile wrapper.
- `lib/prop-firm-evaluation.js` contains a pure challenge-evaluation function for future progress tracking; it does not create a separate challenge product or grant execution rights.

Broker brands (FxPro, Exness, JustMarkets and others) are not hard-coded as supported merely because the member can type their names. Each brand/server needs a real bridge or official API, verified account identity, instrument metadata, valuation and DEMO lifecycle tests.

## Broker bridge telemetry contract

For a prop-firm account, the trusted MT4/MT5/API/FIX bridge must include a `propFirmRisk` object in its authenticated portfolio response:

- `userId`, `broker`, `accountRef`, and `accountMode` must match the exact authenticated account scope. The top-level portfolio response must also echo all four identity fields, even when there are zero open positions.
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

A server-only orchestration helper, `lib/verified-prop-firm-order-execution.js`, composes the verified-profile preflight and trusted risk-approval callback, then calls a mandatory `loadCurrentExecutionGuards` server callback immediately before submission. That final loader must re-read the persisted short-lived REAL authorization, current subscription, verified broker connection and USD valuation capability, plus the account kill switch; any changed/missing prerequisite blocks submission. The helper also checks explicit per-order confirmation, adapter REAL-open capability, quote freshness and exact order/risk-approval binding. It refuses browser-supplied policy/risk approvals and fails closed on missing prerequisites. This is a reusable execution boundary with unit coverage, **not an HTTP route or an active live-trading feature**; no current application order path calls it yet. The repository still has no generic MT4/MT5/API/FIX order-submission endpoint, and existing terminal bridges do not yet implement new order placement. The current API router has no generic MT4/MT5/API/FIX order-submission endpoint, and the current broker bridge adapters implement account discovery, verified portfolio snapshots and position closes—not new order placement. The existing manual DEMO pending-batch and scalping paths remain website paper trading and must not be repurposed as broker execution. The currently deployed bridge services also do not yet guarantee the required `propFirmRisk` block. Until a trusted policy-profile store is applied, every future broker order path calls the verified-profile preflight immediately before submission, bridge telemetry is implemented, and end-to-end DEMO lifecycle tests pass, this must not be described as active funded-account protection. Account discovery alone is not connection verification or trading readiness. It does not automatically read or interpret a firm's website or agreement.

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

Migration `202611300004_prop_firm_account_profiles.sql` adds one account-scoped profile per user/broker account/mode/firm/program/stage. It stores the program stage, rule JSON, source URL and terms version, plus reviewer identity and timestamp. Authenticated members can read only their own profile status; they cannot insert, update, or mark a profile verified through direct table access. Server-side handlers using the service role must authenticate the member, validate the rules with `normalizePropFirmPolicy`, and create a PENDING profile. Only a separately authorized reviewer workflow may transition it to VERIFIED, REJECTED or SUSPENDED. A verified profile must be revalidated against the latest source terms and exact broker account identity before any order preflight.

This migration is a schema foundation only and has not been applied to Supabase. The member submission and reviewer API routes are implemented separately, but remain unavailable until this migration is applied and reviewer IDs are configured. It does not enable prop-firm trading or certify any firm/account.


## Profile submission and review API

The authenticated member endpoint `POST /api/prop-firm/submit-profile` accepts a broker account reference, account mode, firm/program/stage, explicit rule object, HTTPS source URL and terms version. It rejects unknown fields (including caller-supplied user IDs, status and reviewer fields), validates all rule limits with `normalizePropFirmPolicy`, and writes the profile as `PENDING` using the service role only after validating the Supabase bearer token. It returns `tradingEnabled: false`.

The reviewer endpoint `POST /api/prop-firm/review-profile` requires the authenticated user ID to be present in `PROP_FIRM_PROFILE_REVIEWER_IDS`. It permits decisions only on pending profiles and requires the reviewer to submit `sourceReviewed: true` before accepting `VERIFIED`; that attestation is persisted as `rules_source_reviewed` and is required again by the trusted order-preflight helper. Configure that environment variable with explicitly authorized reviewer UUIDs before using the route. A profile's `VERIFIED` status means its submitted programme rules have passed this review only; it does **not** verify broker-account ownership, bridge integrity, instrument mapping or trading eligibility. The API always returns `tradingEnabled: false`. Do not use this status as a substitute for verified broker connection or order-execution preflight.

Both endpoints are registered in the single API router. They require migration `202611300004_prop_firm_account_profiles.sql` to be applied in the target environment; this PR has not applied it to Supabase. The review endpoint is intentionally unavailable until reviewer IDs are configured.


## Production database compatibility

The production `broker_connections` table uses legacy `broker`, `account_identifier_masked` and `last_verified_at` fields. Migration `202611290001_extensible_broker_connections.sql` has been aligned to that schema: it adds canonical `provider` and exact `external_account_id` aliases, preserves masked display identifiers, backfills verification timestamps, synchronizes broker/provider identity, allows validated adapter codes, and moves uniqueness to the exact user/provider/account identity. It fails safely if existing broker/provider values conflict and keeps all connection metadata server-owned. The migration has not been applied to production Supabase.


## Portfolio identity hardening

MT4, MT5 and generic API/FIX portfolio adapters now require the top-level response to echo the exact authenticated `userId`, broker adapter code, account reference and account mode. This check runs even when the account has no open positions; an empty positions array is not accepted as proof of account ownership. Each open position is independently checked against the same account scope. Bridge services must update their portfolio response contract accordingly before discovery or monitoring can be considered verified.
