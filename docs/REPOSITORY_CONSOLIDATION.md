# Young Tiger FX — consolidated delivery and preview gate

**Audit date:** 9 December 2026  
**Repository:** `traderwin-official/Traderwin`  
**Production:** https://traderwin-naq2.vercel.app/  
**Single review candidate:** [PR #90](https://github.com/traderwin-official/Traderwin/pull/90)  
**Release policy:** preview and verification only; production requires separate explicit approval.

## One project, two DEMO experiences

Young Tiger FX remains the existing Traderwin project, repository, main Supabase database and Vercel production project. Do not create a replacement platform or replace the user's existing database.

- **Website DEMO:** the existing member-facing virtual/paper trading terminal inside `index.html#demoSimulator`. Manual trades, paper scalping, positions, history and portfolio controls remain website-only. No broker orders or real money.
- **Broker-connected MT5 DEMO:** separate `/demo.html` and `/mt5-connect.html` routes. These pair a user's own MT5 terminal; they do not replace website DEMO.
- **REAL:** remains isolated and locked. Neither a subscription, license, DEMO pairing nor a bot toggle authorizes live execution.

## Consolidated branch and PR disposition

- PR #90, branch `feature/young-tiger-analyst-macro-quality-20261209`, is now the single draft review candidate targeting `main`. It includes the full PR #88 platform/MT5 source tree plus the Analyst external-factor work.
- PR #88 was closed as superseded by PR #90 after confirming that PR #90's head contains PR #88's head as an ancestor. No source changes were discarded.
- Earlier MT5 stack PRs #85/#86 and prior root integration branches remain superseded; do not reopen duplicate implementations.
- PR #90 remains a draft. It has not been merged.

## Current implementation in the combined candidate

### Platform and DEMO
- Dashboard and existing member journeys are preserved.
- Website paper DEMO remains distinct from broker-connected MT5 DEMO.
- Manual and automated paper trading, position management, portfolio risk controls and the existing website scalping workflow remain in the platform.
- Standalone Tiger Scheme MT5 EA remains a separate product path.
- Website MT5 Start Bot remains disabled until the complete terminal order lifecycle passes broker-side DEMO acceptance.

### Market Analyst and external factors
- Deterministic completed-candle analysis and higher-timeframe confirmation remain authoritative.
- BLS monthly CPI/core CPI, unemployment, payroll and wages use public API v1 without a key, or registered API v2 when configured. Public v1 has lower request limits; results are cached for up to 12 hours per warm function instance.
- BEA NIPA Table T20807 supplies monthly PCE/core-PCE context but still requires a BEA API key.
- CFTC COMEX Gold positioning is weekly, delayed context only.
- Federal Reserve FOMC meeting dates are date-range context; active meeting dates receive a conservative whole-date blackout in US Eastern time.
- US Treasury nominal and TIPS real 10-year yields are daily end-of-day context only.
- The Analyst screen now displays each external-factor status, selected observations and source audit.
- Signed independent evidence is validated but remains UNAVAILABLE until a genuine aggregator endpoint, token, HMAC secret and at least three independently verified provider identities are provisioned.
- GDELT/BiQuote missing or incomplete data remains UNKNOWN; no empty feed is promoted to CLEAR.
- Optional Vercel AI Gateway commentary remains disabled by default to avoid unapproved billable calls.

## Live infrastructure audit

### Vercel
- The only recent ready preview found on the Analyst branch was built from an older commit (`9f223a...`), 21 commits behind the combined candidate. It is not the final acceptance preview.
- Vercel checks on the current candidate report the account deployment build-rate limit. Do not treat the old preview as proof of the latest code.
- Retry one preview build after the account limit clears, using the existing `traderwin-naq2` project and its existing preview environment. Do not deploy to production.

### Supabase
- The existing main project has the website DEMO tables required for the laptop preview.
- The MT5 terminal binding, command, account-guard and runner-lease tables are not present in the main project. The new MT5 migrations are included in the PR but have not been applied.
- No migration or schema mutation is authorized as part of this preview preparation.
- Current advisor findings include leaked-password protection disabled, RLS init-plan performance notices, multiple permissive policy notices and a duplicate index. Review these separately before production release; do not change access policies automatically.

### Railway
- The existing `Young Tiger FX DEMO Scalping Lab` `demo-test` environment contains the `mt5-multi-tenant-bridge` service.
- Its latest deployment succeeded and Railway's `/healthz` healthcheck passed. Its demo-test domain is `mt5-multi-tenant-bridge-demo-test.up.railway.app`.
- This proves bridge process health only. It does not prove a user's terminal is paired, fresh terminal telemetry is flowing, or broker orders are accepted. No REAL execution is enabled.

## Latest combined-work audit — 9 December 2026

### Source and CI state
- PR #90 remains OPEN and DRAFT, targeting `main`. Its current PR head is `d4692771fdf72f27806b24a5f27c55b5b3f8f93a`.
- The previously verified application-code commit `a9d6872ebec3d0fb33af2e3a9ef0ee65eaf76173` passed **1,146 Node.js tests, 0 failures**, full Traderwin checks, MT5 telemetry validation, and MetaEditor compilation of `YoungTigerBridge.mq5` and `TigerSchemeAI.mq5` with **0 errors and 0 warnings**.
- A later branch commit `f77059b8e381b9ec596365c51f3e9c290ee653f0` has successful Node.js tests and Traderwin checks. Its Vercel `traderwin` deployment is READY.
- Important: `f77059b8` is an ancestor and is **six commits behind** the PR #90 head `d4692771`. Therefore the READY deployment is not the exact current PR head. Do not use it as final acceptance evidence for PR #90.
- The current PR-head GitHub status still reports Vercel build-rate-limit failures for both Vercel projects. A fresh preview from `d4692771` is still required. Do not pay to bypass the quota or deploy production.
- The Treasury yield adapter test correction remains validated on the earlier passing application-code head: nominal `BC_10YEAR`, real-yield `TC_10YEAR`.

### Read-only Supabase environment audit
Two ACTIVE_HEALTHY Supabase projects are visible. They must not be conflated:
- `whcmrzdvaiqfmgvlfqxo`: the existing primary/auth project. Read-only inspection found 51 public tables and no `mt5_%` tables.
- `mexyezwhojjjzojvdfzl`: the isolated `Young Tiger FX DEMO Scalping` project. Read-only inspection found 47 public tables, including `mt5_execution_command_events`, `mt5_execution_commands`, and `mt5_terminal_bindings`, plus the DEMO/scalping tables. RLS is enabled on the inspected MT5 and scalping tables; the read-only policy query returned no explicit table policies for those tables.
- The isolated project's recorded migrations currently extend through `20261202152429` for MT5 applied-command evidence. The later MT5 account guard, scalping runner lease, stop/cancel, cumulative-fill and stop-ack repair migrations listed in the current PR have not all been confirmed applied there.
- No schema was changed during this audit. Do not apply migrations until the correct project, migration order, grants/RLS model, and rollback path are reviewed. The primary/auth project remains separate from isolated DEMO storage.

### Supabase security posture — read-only check
- The inspected MT5 command, terminal-binding, DEMO preference and worker-lease tables have RLS enabled.
- The inspected tables have no explicit policies and no SELECT/INSERT grants to `anon` or `authenticated`; the `service_role` has the required server-side privileges. This is consistent with a server-only data-access design, so do not add broad user policies merely to silence the RLS-without-policy advisor notice.
- Supabase security advisors also report leaked-password protection disabled on both projects. This is an Auth configuration hardening item to review with the owner; it was not changed during this audit.
- Other advisor notices include RLS-without-policy on server-only tables. Each must be assessed with table grants and application access paths before changing policies.

### Broker execution readiness
- The current MT5 code and bridge remain a telemetry/control and PREPARE foundation, not an accepted broker-order executor.
- The EA does not yet pass full end-to-end broker DEMO acceptance for market entry, per-ticket close, pending cancellation, partial/ambiguous fill recovery, restart reconciliation, and broker-side stop-risk verification.
- Keep MT5 Start Bot disabled until the server/SQL/EA lifecycle is implemented and tested against the user's own DEMO terminal.
- REAL execution remains locked.

### Railway bridge — live environment check
- The `Young Tiger FX DEMO Scalping Lab` `demo-test` environment currently reports `mt5-multi-tenant-bridge` ONLINE, one running replica, zero recent failures, zero warnings/criticals, and no pending staged changes.
- The latest deployment reports SUCCESS. The configured healthcheck is `/healthz`; service domain is `mt5-multi-tenant-bridge-demo-test.up.railway.app`.
- The last 24-hour runtime/HTTP log query returned no entries. CPU and memory usage were very low (memory average approximately 22 MB), consistent with an idle bridge. This is not evidence of a paired MT5 terminal or active broker traffic.
- No Railway configuration, variables, deployment or restart was changed during this check.

### External intelligence readiness
- BLS, BEA, CFTC, FOMC and Treasury adapters are contextual source integrations; they do not independently authorize a direction or clear event risk.
- BEA monthly PCE requires an owner-configured BEA API key.
- The signed independent-evidence aggregator requires a real HTTPS endpoint, API token, HMAC secret and at least three contractually verified independent provider identities.
- A complete licensed economic calendar with actual/consensus/revision values and authoritative publication timestamps remains outstanding. Official FOMC dates alone do not clear all USD event windows.
- Commercial XAUUSD, broad-USD, ETF-flow and geopolitical sources require verified provider rights and credentials. Missing coverage remains UNKNOWN/WAIT.

### Other release dependencies
- Website DEMO remains paper-only and must be browser-tested on the exact PR-head preview.
- Deriv account authorization is not equivalent to broker order execution.
- Payment provider merchant credentials, webhook/settlement verification and complete member journeys remain outstanding.
- Independent security review and production monitoring remain release gates.
- Keep Vercel + Supabase; Cloudflare migration is not selected. Railway bridge health does not prove terminal pairing or broker execution.

## Laptop preview acceptance sequence

Use [LAPTOP_PREVIEW_RUNBOOK.md](LAPTOP_PREVIEW_RUNBOOK.md) only after a fresh preview is built from the exact PR #90 head. The existing READY URL is an older ancestor build and is useful only for preliminary navigation, not final acceptance.

## Remaining release gates

1. Build a fresh Vercel preview from PR #90 head `d4692771` and verify website DEMO and Smart Analyst in a browser.
2. Confirm which Supabase project is the primary auth/database and which is isolated DEMO; review all pending migrations, RLS/grants, and rollback before any application.
3. Complete MT5 server/SQL/EA order lifecycle and real-terminal DEMO acceptance.
4. Configure genuine independent intelligence providers, BEA key, and complete licensed calendar; retain UNKNOWN/WAIT when coverage is incomplete.
5. Complete payment merchant settlement, member journeys, security review and operational monitoring.
6. Obtain explicit approval before production merge/deployment. REAL stays locked.

**Current decision:** source validation is strong on previously tested commits; the exact PR head still needs a fresh preview and current-head CI confirmation. Website DEMO/Analyst can proceed to controlled preview review after that. MT5 broker execution and REAL trading are not approved.

## Ordered six-step completion audit — 9 December 2026

This section supersedes older head-SHA and preview references elsewhere in this document. The live PR metadata confirms current PR #90 head `a4e0d7bfa0240630dab2f570fa753de27b4fb077`; the tested application-code checkpoint is `a9d6872ebec3d0fb33af2e3a9ef0ee65eaf76173`. The current head is four documentation-only commits after that tested code checkpoint. The older READY preview is eight commits behind the current PR head and is not acceptance evidence. Exact-head Vercel preview remains blocked by the account deployment quota.

### 1. Integrate existing work carefully — COMPLETE AS A REVIEW CANDIDATE
- Existing platform, website paper DEMO, standalone MT5, broker bridge, portfolio/risk controls and Analyst external-factor work are consolidated in PR #90; duplicate predecessor PRs are superseded.
- The tested application-code checkpoint passed 1,146 Node.js tests, Traderwin checks, MT5 telemetry validation, and both MetaEditor EA compiles with zero errors and zero warnings.
- The exact current PR head adds documentation only after that tested code checkpoint. The candidate remains OPEN and DRAFT; this is integration completion for review, not a merge or release.

### 2. Improve analysis quality — IMPLEMENTED WITH EXTERNAL-EVIDENCE BLOCKERS
- Completed-candle validation, higher-timeframe context, support/resistance, market structure, liquidity sweep/continuation, Fibonacci context, spread/RR checks, gold reference comparison, source attestation and fail-closed UNKNOWN/WAIT gates are present.
- Existing tests cover stale/future evidence, source identity, instrument/timeframe mismatch, insufficient independent sources, conflicting direction, missing liquidity, spread, news blackout and unverified gold reference.
- Full independent corroboration is not yet available: the signed aggregator endpoint/token/HMAC and three verified provider identities, BEA API key, complete licensed calendar, and commercial feed credentials/rights are absent. No data source is fabricated or silently promoted to CLEAR.

### 3. Test BUY / SELL / WAIT decisions — CODE-LEVEL TESTS PRESENT
- Shared scalping and standalone decision tests cover valid BUY candidates, WAIT when corroboration is absent, stale quotes, wrong account binding, invalid payloads, direction/instrument mismatch and market-gate vetoes.
- The standalone decision endpoint remains short-lived, account-scoped and non-authorizing by default. These are automated tests, not evidence of profitable live signals.

### 4. Test the trading lifecycle — SERVER STATE MACHINE TESTED; WEBSITE MT5 BRIDGE NOT ACCEPTED
- Lifecycle tests cover PREPARED, one-time submission intent, UNKNOWN timeout, reconciliation, acceptance, cumulative partial fills, unique deal IDs, rejection/cancellation and account/order identity mismatch.
- Important implementation distinction confirmed by source inspection: the standalone `TigerSchemeAI.mq5` contains market-entry, per-ticket full-close and protective-stop routines with broker-history verification. It is a separate licensed EA product path; it is not the website-connected multi-tenant bridge. Its current entry routine treats a partial fill as unresolved and requires reconciliation rather than completing a cumulative-fill recovery.
- The website `YoungTigerBridge.mq5` confirms bot-owned pending-order cancellation and broker-side protective-stop modification, but it does not yet implement the website bridge's broker market-entry and per-ticket close command handlers. The server execution coordinator also intentionally does not advertise/enable those mutation capabilities.
- Therefore the standalone EA's order routines must not be represented as proof that website MT5 DEMO execution is complete. Reuse/adapt the proven routines only through the versioned account-bound bridge protocol, with idempotent commands, durable deal reconciliation, restart recovery, and broker-side proof.
- Keep website MT5 Start Bot disabled until the bridge protocol, SQL ledger, server executor and EA handlers pass an end-to-end test on the owner's paired MT5 DEMO terminal. Website DEMO remains paper-only; REAL remains locked.

### 5. Test payments and broker connections — CONTRACT TESTS PRESENT; PROVIDER SETTLEMENT/PARITY PENDING
- Automated tests cover M-Pesa schema compatibility, callback fulfilment, duplicate receipt protection, standalone-bot payment verification, broker adapter contracts and DEMO-vs-REAL separation.
- These tests do not verify live merchant settlement credentials, actual provider webhook signatures/settlement, a complete member purchase journey, or a real MT5 terminal/broker session. Those external acceptance steps remain open; do not claim a successful payment or broker connection without provider evidence.

### 6. Measure performance — BACKTEST/WALK-FORWARD TOOLING TESTS PRESENT; NO VERIFIED STRATEGY RESULT YET
- Backtest tests cover malformed history, session gaps, cost assumptions, honest no-signal output, win rate, expectancy, profit factor, drawdown, 15-position cap, bid/ask spread, adverse slippage, stop gaps, profit lock and separated walk-forward holdout.
- The repository includes CSV-driven backtest and walk-forward runners. No owner-supplied, broker-verified historical M1 dataset and matching commission/swap/spread assumptions were available in this audit, so no win rate, expectancy or profitability claim is made.
- Next valid measurement requires a timestamped broker-history dataset and realistic per-symbol trading costs; forward DEMO must then be observed before any REAL consideration.

### Current ordered result
Step 1 is complete as a consolidated, tested review candidate. Steps 2 and 3 have substantial implementation and automated coverage but still depend on missing independent data/provider evidence for full acceptance. Steps 4 and 5 have contract/state-machine coverage but lack real terminal execution and merchant settlement acceptance. Step 6 has tested tooling but lacks verified input history and measured strategy results. No production merge/deployment, migration, paid provider activation or REAL trading is authorized.


## Final exact-head verification update — 9 December 2026

This addendum supersedes every earlier PR-head SHA, workflow and preview-status statement above.

- Current PR #90 head: `ef1679bb82939ff795d59b7816a3f2127eab34eb`.
- All four GitHub Actions workflows for this exact SHA completed successfully: Node.js tests; MT5 telemetry core validation; full Traderwin checks (including disposable PostgreSQL migration/compatibility checks); and MetaEditor compilation of both `YoungTigerBridge.mq5` and `TigerSchemeAI.mq5`.
- Vercel was queried for this exact SHA in both linked projects (`traderwin` and `traderwin-naq2`). Neither project currently has a deployment for this commit. The older READY preview is not exact-head acceptance evidence. Do not pay to bypass the quota or deploy production.
- PR #90 remains OPEN, DRAFT and mergeable, targeting `main`. No merge, production deployment, Supabase migration, provider activation or REAL trading change was made.

### Consolidated six-workstream disposition
1. Integration: one consolidated review candidate; exact-head CI passes. Exact-head browser preview and visual/functional acceptance remain outstanding.
2. Analysis: deterministic technical gate and macro context adapters are implemented and tested. Complete external corroboration still requires owner-provisioned BEA access, a genuine signed aggregator with at least three independently verified providers, and licensed complete calendar/market feeds. Missing evidence remains UNKNOWN/WAIT.
3. BUY/SELL/WAIT: conservative evidence fusion and automated decision tests are present. Tests do not establish live accuracy or profitability.
4. Trading lifecycle: server-side lifecycle/command safeguards and telemetry are tested. The website-connected MT5 EA/bridge still lacks the complete broker market-entry and per-ticket close lifecycle; partial-fill and restart reconciliation plus broker-side proof remain release gates. The standalone EA is a separate product and does not prove website execution readiness. Keep website Start Bot disabled.
5. Payments and brokers: callback/fulfilment and broker-adapter contracts are tested. Live merchant settlement, real provider callback verification, full member purchase journeys and broker sessions require owner credentials and controlled transactions.
6. Performance: backtest/walk-forward tooling is tested. No verified broker M1 history with matching spread, commission and swap assumptions was supplied, so no performance result is claimed. Forward DEMO observation remains required.

### External/laptop dependencies — do not simulate
- A paired owner-controlled MT5 DEMO terminal is required to verify broker login/server/symbol, live quote parity, order fills/rejections/partial fills/cancellations, protection, close, timeout and restart recovery.
- Merchant credentials and provider-side transactions are required to prove payment settlement.
- Genuine provider credentials, endpoint, signatures and licensing are required to prove independent intelligence coverage.
- Broker-verified historical candles and trading-cost inputs are required for valid strategy performance measurement.

Until those inputs are available, the platform must remain fail-closed: website DEMO is paper-only, MT5 Start Bot stays disabled, missing Analyst evidence remains WAIT/UNKNOWN, and REAL stays locked.

## Latest consolidated checkpoint — 11 December 2026

This checkpoint supersedes older head-SHA and command-poller descriptions above where they conflict.

### Analyst and validation
- Tiger AI Analyst V3 market-structure work (completed-candle M5/M15/H1/H4 context, structural breaks, liquidity-sweep proxies, protected swings and FVG status) is integrated into this consolidated branch.
- The integration is descriptive research only. It does not authorize orders, and sweep/FVG labels are not proof of institutional order flow.
- At commit `9c5a439`, Node.js tests, Traderwin checks and both Vercel preview checks passed. Subsequent documentation-only corrections moved the branch head to `36a5b35462550b08a7e6ffaddfa0a09f34684c2f`.
- At this latest head, both Vercel project checks are READY and the Node.js test workflow has passed. Traderwin checks, MT5 telemetry validation and the Windows MetaEditor compile workflow were still running at the time of this checkpoint. Do not claim those three workflows passed until their final results are observed.

### Website MT5 control versus execution
- The website bridge EA has opt-in DEMO command polling, durable replay protection and acknowledgement handling. `STOP_BOT` is supported: it disables future entries and cancels verified bot-owned pending orders while existing positions remain protected.
- `START_BOT` is deliberately rejected because the website bridge does not yet have an enabled strategy-driven order executor.
- Market entry, per-ticket close, pending cancellation as a complete lifecycle, partial/ambiguous fill recovery, restart reconciliation and broker-calculated portfolio stop-risk proof are not yet accepted end to end. Website MT5 DEMO is therefore NOT EXECUTION-READY.
- The standalone Tiger Scheme EA is a separate licensed product. It reads the broker login/server dynamically, but its current safety guards require a USD-denominated DEMO account in MT5 hedging mode. Broker switching needs no source-code edit only when the destination account meets those constraints and passes broker-specific symbol, sizing, stop/fill and terminal acceptance. This is not universal support for every MT5 account type or broker.
- Do not issue pairing tokens, enable website Start Bot, distribute the standalone EA for unattended use, or enable REAL execution before the relevant acceptance gates and explicit owner approval.

### External intelligence and payments
- Independent multi-provider evidence remains unavailable until a genuine aggregator endpoint, bearer token, HMAC secret, at least three verified independent provider identities and the necessary commercial data rights are configured. BEA PCE also needs its API key; a complete licensed calendar and commercial intraday/reference feeds remain outstanding. Missing or stale evidence stays UNKNOWN/WAIT.
- The standalone M-Pesa callback checks checkout ID, amount, payer phone and receipt, then queries Daraja before atomic license fulfillment. This is code-level protection, not proof of live merchant settlement. Daraja credentials, shortcode/passkey, callback registration, Safaricom approval and controlled sandbox/production verification remain owner-side dependencies.
- Payment and broker acceptance still require real provider credentials and controlled external transactions. No successful live payment or broker trade is claimed.

### Release decision
- PR #90 remains OPEN and DRAFT against `main`. Production has not been merged or deployed from this candidate.
- The remaining work that cannot be truthfully completed from source alone is external credential provisioning, account pairing, broker-side DEMO acceptance, live provider settlement verification, and owner review on the exact preview.
- Keep Vercel + Supabase as the selected platform; do not migrate hosting or apply unreviewed Supabase migrations. REAL remains locked.

### Verified MT5 compiler evidence — 11 December 2026

The completed GitHub Actions MetaEditor job for commit `8e6ba06caf22bdcaa8bbbca56408578125c9c1bf` produced both compiled EA artifacts. The archived MetaEditor logs explicitly report:
- `TigerSchemeAI.mq5`: **0 errors, 0 warnings**.
- `YoungTigerBridge.mq5`: **0 errors, 0 warnings**.

The compile archive is retained as GitHub Actions artifact `young-tiger-mt5-compile-f6be77aa5dca4d03f4cc8f5efda15368a8820a73` (expires 10 January 2027). This proves the two source files compile in the CI MetaEditor environment. It does not prove the EA is attached/configured in the user's terminal, a broker accepts orders, the website bridge can start an execution strategy, or a live DEMO lifecycle has passed. The website bridge still rejects START_BOT and remains non-executing.


## Standalone monthly license renewal implementation — 11 December 2026

- Added migration `202612110001_standalone_bot_license_renewals.sql` to the development branch. It adds an optional renewal target to bot orders, prevents more than one pending renewal per license, and creates an append-only renewal event ledger.
- Checkout renewal validation requires the existing monthly license key, the same product code, an eligible ACTIVE/EXPIRED monthly license, and the original purchase email. Lifetime, suspended, revoked, mismatched-product and wrong-email renewals are rejected.
- After Daraja checkout verification, the atomic database RPC extends the existing license by 30 days from the later of its current expiry or payment time. It preserves the existing key and MT5 login/server binding; it does not create a second license or send a replacement key.
- Receipt uniqueness, order row locking, license row locking, one renewal event per order and the already-fulfilled guard protect against duplicate callback replay. RPC execution remains restricted to `service_role`.
- Added Node contract tests and a disposable-PostgreSQL integration test for expired-license renewal, idempotent callback replay, no duplicate license issuance and wrong-customer rejection. CI now creates an isolated license-test database and applies the standalone migrations in order before running that SQL test.
- The storefront still explicitly disables customer purchases pending product release acceptance. The new renewal path is source-only until CI passes and the ordered migrations are reviewed/applied to the correct Supabase project. No live project schema, payment credentials, merchant settings or production deployment was changed.
