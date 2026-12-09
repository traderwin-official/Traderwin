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

## Latest combined-head validation — 9 December 2026

The current PR #90 head `a9d6872ebec3d0fb33af2e3a9ef0ee65eaf76173` completed its GitHub Actions checks:

- Node.js suite: **1,146 passed, 0 failed**.
- Full Traderwin checks: **passed**, including JavaScript/serverless and inline-page syntax checks, worker image build, and disposable PostgreSQL migration/RPC integration checks.
- MT5 telemetry core validation: **passed**.
- MetaEditor compile: **YoungTigerBridge.mq5 and TigerSchemeAI.mq5 both compiled with 0 errors and 0 warnings**.
- The Treasury yield fixture was corrected to exercise the actual nominal `BC_10YEAR` and real-yield `TC_10YEAR` feed fields; the current combined run passed.

These checks establish source and isolated-test validation only. They do not prove a live Supabase migration, terminal pairing, broker order lifecycle, or production runtime.

### Deployment status at the same head

- The Vercel GitHub checks are still blocked by the account-level `api-deployments-free-per-day` limit. The READY Vercel preview comment points to an older deployment and must not be used as proof of the current head.
- The current-head Vercel preview must be built after the limit clears. Do not spend to bypass the limit or deploy production.
- A Cloudflare `tiger-scheme` worker build reported failure for this head. Cloudflare is not the selected hosting path for Young Tiger FX; keep the Vercel + Supabase architecture and do not migrate the platform to Cloudflare.
- Railway `demo-test` bridge health is separate from end-to-end MT5 terminal/broker acceptance.

## Laptop preview acceptance sequence

Use the runbook at [LAPTOP_PREVIEW_RUNBOOK.md](LAPTOP_PREVIEW_RUNBOOK.md). The final preview URL must be taken from the successful deployment of the current PR #90 head, not from an older branch deployment.

## Remaining release gates

1. Successful current-head Vercel preview deployment and browser test of website DEMO and Analyst.
2. Real independent evidence aggregator and verified provider rights/identities.
3. BEA key if monthly PCE observations are required in the preview.
4. Complete licensed economic calendar with actual/consensus/revisions and authoritative release timestamps.
5. Supabase MT5 migration review and explicit approval before application.
6. MetaEditor compile and full real-terminal MT5 DEMO acceptance: pairing, account identity, quote parity, entry/close/reconciliation, restart, risk and kill-switch tests.
7. Payment merchant settlement credentials, complete member journeys and independent security review.
8. Explicit production merge/deployment approval.

**Current decision:** ready for a controlled website-Demo/Analyst preview once Vercel allows the current-head build; not approved for MT5 broker order execution or REAL trading.
