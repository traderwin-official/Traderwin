# Young Tiger Prop Firm — standalone project master plan

**Working product name:** Young Tiger Prop Firm  
**Relationship:** A separate Young Tiger business/product, not a mode or replacement for Young Tiger FX.  
**Repository:** Shared development home for now; project boundaries remain explicit.  
**Current stage:** Architecture and policy foundation only. No public challenge sales, live capital allocation, funded payouts or real-money trading are enabled.

## Product goal

Build a transparent trader-evaluation and, only after legal and capital readiness, funded-trader program. Traders qualify through a rule-based evaluation using simulated accounts first. Young Tiger FX remains the trading technology product; Young Tiger Prop Firm owns evaluation programs, participant lifecycle, rulebooks, review decisions and any future funding operations.

## Keep the two products distinct

| Young Tiger FX | Young Tiger Prop Firm |
| --- | --- |
| Trading platform, analysis, broker connections and bot tools | Evaluation programs, challenge accounts, rule compliance and trader qualification |
| Member DEMO and separately gated REAL modes | Simulated evaluation accounts by default |
| Broker connection and strategy features | Firm rule profiles and challenge state machine |
| Subscription and standalone bot products | Separate product terms, pricing, participant records and support |
| Does not promise funding | Does not promise passing guarantees funding |

Shared services may be reused behind explicit interfaces: authentication identity, broker adapters, market-data validation, risk calculations, audit logging and notifications. Do not share account balances, challenge states, payment entitlements, live authorizations or payout records across product boundaries.

## Phase 1 — zero-capital foundation (build first)

- Create a separate product route/app shell and navigation identity; no paid challenge checkout.
- Build a program catalogue with versioned rules and clear DEMO/simulated labels.
- Create participant application and eligibility review states.
- Provision isolated simulated challenge accounts; never attach a challenge to a member's personal REAL account.
- Record starting balance/equity, trading days, closed/open positions, daily loss, total drawdown, profit target progress and rule breaches from trusted server-side data.
- Use immutable event/audit history for account creation, trade events, policy changes, breach decisions and reviewer actions.
- Freeze a rulebook version for each challenge so rules cannot silently change mid-challenge.
- Build participant and internal reviewer dashboards.
- Run free-invitation test cohorts before considering payments.

## Phase 2 — evaluation engine

Challenge lifecycle: DRAFT → PUBLISHED → APPLIED → APPROVED → ACTIVE → PASSED | FAILED | EXPIRED | CANCELLED

- Evaluate profit target, minimum trading days, daily loss, maximum loss, position/risk caps, consistency and program-specific rules.
- Calculate loss using the exact basis defined in the versioned program rules (balance or equity, initial balance or high-water mark, timezone/day reset).
- Use trusted server snapshots and event reconciliation; stale/missing market/account data blocks new challenge entries and marks the evaluation for review.
- Make breach decisions deterministic, explainable and auditable.
- Permit manual reviewer override only with reason, reviewer identity and immutable audit entry.
- Provide a participant statement with exact rule version and calculations.
- Support simulated MT5/MT4 environments only after verified bridge connectivity and lifecycle testing.

## Phase 3 — controlled external broker integrations

- Connect external broker accounts only through explicitly provisioned MT4/MT5/API/FIX adapters.
- Keep broker brand separate from transport; an advertised broker name does not mean a connection is provisioned.
- Verify account ownership, server, mode, currency, contract metadata, quote freshness, volume rules and P&L conversion.
- Check each firm's written rules before permitting EAs, scalping, news trading, copy trading or weekend holding.
- Keep challenge accounts isolated from participant personal accounts and Young Tiger FX REAL account authorization.
- Fail closed when broker, policy, instrument or valuation cannot be verified.

## Phase 4 — legal, capital and payout readiness (blocked until separately approved)

Before offering paid evaluations or funded accounts, obtain jurisdiction-specific legal and tax advice for the operator and target countries, document the business model, risk disclosures, consumer terms, data protection, dispute handling, payment/refund process and any financial-services permissions that may apply. Establish actual operating capital and a ring-fenced payout reserve before promising payouts.

Do not advertise guaranteed funding, income or payouts; call simulated accounts live company capital; take challenge fees while payout obligations, legal basis and refund handling are unresolved; enable REAL trading or accept deposits into a trading account through this evaluation product; or treat evaluation fees as guaranteed trading capital or payout reserves.

## Rulebook data contract

Every published program version must state: program/stage; account currency and simulated starting balance; profit target and balance/equity basis; daily loss amount/percentage, calculation basis, reset timezone and reset time; maximum overall loss and calculation basis; minimum/maximum trading days, time limit and inactivity expiry; per-trade and aggregate risk limits, maximum concurrent positions and prohibited instruments; EA, scalping, news, copy-trading, weekend and overnight permissions; consistency rules, prohibited conduct, breach treatment, review/appeal process; future payout eligibility and split only for a legally approved funded stage; rule version, effective date, source/approval and change log.

No firm or program defaults are assumed. Rules must be entered from the exact current written program terms, independently reviewed and versioned. The prop-firm policy module is the first fail-closed risk-policy foundation; it is not yet wired into order submission and does not implement all evaluation rules.

## Core data domains (design before migration)

Use a dedicated ytpf_ namespace or a separate Supabase project once the product boundary is chosen. Do not reuse Young Tiger FX subscription or REAL-account tables for challenge entitlements.

- ytpf_programs, ytpf_program_versions
- ytpf_applications, ytpf_participants
- ytpf_challenge_accounts, ytpf_account_snapshots
- ytpf_trading_days, ytpf_trade_events, ytpf_rule_evaluations
- ytpf_breaches, ytpf_reviews, ytpf_appeals
- ytpf_audit_events
- Future-only: ytpf_funded_accounts, ytpf_payout_ledger, ytpf_refunds

Participant reads must be owner-scoped with RLS. Evaluation writes and breach decisions must be server/service-role only. Audit records should be append-only. Never store broker passwords or API secrets in these product tables.

## Acceptance gates before any public release

1. Rulebook unit and property tests cover boundary values, day rollover, timezone, equity/balance basis, open losses, floating P&L and concurrent positions.
2. Integration tests prove RLS isolation between participants and between Young Tiger FX and Young Tiger Prop Firm.
3. Replay tests reproduce the same evaluation result from the same immutable event sequence.
4. Idempotency and concurrency tests prevent duplicate trades, double-counted days and duplicate breach decisions.
5. Stale feed, disconnected broker, missing account snapshot and unknown instrument all fail closed.
6. Participants can inspect why a rule passed/failed; reviewer actions are fully audited.
7. Security review, backup/restore test, incident/appeal process and support runbook completed.
8. Legal, capital, payout-reserve and payment/refund gates approved separately before any paid or funded offer.

## Immediate work queue

- [x] Add firm-neutral policy normalization and fail-closed pre-trade checks.
- [x] Add tests for risk, drawdown and strategy permission boundaries.
- [x] Document the broker-vs-prop-firm distinction and account verification.
- [ ] Add evaluation-rule model and pure deterministic evaluation engine.
- [ ] Add standalone product shell/navigation without checkout.
- [ ] Add isolated schema with RLS and append-only audit events after schema review.
- [ ] Add participant/reviewer workflows and simulated challenge account lifecycle.
- [ ] Connect evaluation checks to the actual paper order-entry path.
- [ ] Add reporting, appeal and reproducible evaluation statements.
- [ ] Complete legal/capital readiness review before any commercial funding product.

## Deployment and release discipline

Develop this as a separate project feature set and test in preview only. Do not merge or deploy production just because the shared Young Tiger FX Vercel build allowance becomes available. The eventual release plan should bundle compatible, tested changes but preserve separate feature flags, data boundaries, migration review and rollback paths for both products. Production deployment and production database migration still require the owner's explicit approval.