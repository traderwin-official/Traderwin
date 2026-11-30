# Prop-firm account compatibility

Young Tiger FX connects prop-firm accounts through the same broker-neutral
MT4/MT5/API/FIX adapter layer used for personal broker accounts. A prop firm is
an account program and rule set, not a broker transport: the actual trading
account still has to be connected through its broker/server and verified
account identity.

## Rule profiles

lib/prop-firm-policy.js provides a fail-closed policy normalizer and
pre-trade evaluation function. It deliberately has no hard-coded FTMO,
FundedNext, The5ers, Funding Pips or other firm limits. Rules vary by program,
account size, evaluation/funded stage, purchase date and agreement revision.
A profile must be transcribed from the member's current firm dashboard and
terms, reviewed, and versioned before it can be trusted.

The current policy gate checks:
- Account mode (DEMO or REAL) and a verified, fresh server-side account state.
- Daily and overall drawdown percentages, with explicit loss-basis labels.
- Per-trade and aggregate open-risk limits and maximum concurrent positions.
- Whether EAs, scalping, restricted-news trading and weekend holding are allowed.
- Unknown policy, missing rule flags, unverified account snapshots and mismatched
  account modes fail closed.

The gate is a reusable policy module with unit tests. It is not yet connected to
the broker order-submission path or member-facing policy editor, and must not be
presented as active prop-firm protection until that integration and end-to-end
tests are complete. It does not itself read or interpret a firm's website or
agreement.

## Required integration before enabling a prop-firm account

1. Member selects the prop firm, program/stage and broker server/transport.
2. Member enters only non-secret rule details and confirms the current agreement
   revision; broker credentials remain in the trusted broker connection flow.
3. A trusted server-side review verifies the policy against the firm's current
   rules. Save a versioned, account-bound policy; do not trust browser-submitted
   limits as authoritative.
4. Connect and verify the exact DEMO/evaluation or funded account identity,
   currency, symbol/contract metadata, quote freshness and risk valuation.
5. Pass DEMO lifecycle tests for entry, fill, cancel, close, reconnect and
   reconciliation. Only then can the policy gate be called immediately before
   each order and rechecked against current account state.
6. Keep REAL trading behind the existing subscription, authorization,
   account-verification, risk-acknowledgement and owner-release gates. A prop
   firm connection never unlocks REAL execution by itself.

## Important restrictions

Each firm's current rules may restrict EAs, latency-sensitive scalping, copy
trading, news trading, weekend holding, minimum trading days, consistency,
lot sizes, prohibited strategies or payout eligibility. These are not
interchangeable across firms or programs. Young Tiger FX must default to
blocking an unverified strategy or restriction and must never promise that a
firm permits a particular bot or scalping technique without checking its
current written rules.

The initial policy module does not yet model profit targets, minimum trading
days, consistency formulas, news blackout schedules, inactivity deadlines,
payout conditions or firm-specific prohibited-strategy definitions. Those
must be added only with an explicit, versioned rule specification and tests.
No prop-firm account has been connected or certified by this code change.
