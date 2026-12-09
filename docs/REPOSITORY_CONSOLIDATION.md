# Young Tiger FX — repository consolidation and release gate

**Audit date:** 9 December 2026  
**Repository:** `traderwin-official/Traderwin`  
**Production:** https://traderwin-naq2.vercel.app/  
**Policy:** development consolidation only; production release requires separate explicit approval.

## Product boundaries that must remain intact

Young Tiger FX is one platform in the existing Traderwin repository and Supabase/Vercel projects. Do not create a second platform or database.

The platform must retain two separate DEMO experiences:
- **Website DEMO:** virtual/paper trading for members, including manual trading, existing partial exits, position history, portfolio controls and the existing paper scalping workflow.
- **Broker-connected DEMO:** a separately paired MT5 terminal path. It must not replace the website DEMO until a separately approved migration plan exists.

REAL account support remains structurally isolated and locked. A subscription, EA licence, broker connection or DEMO test never authorizes REAL execution. Manual positions must not be enrolled in bot management or closed without explicit permission.

## Current development branch stack

The final consolidated review candidate is `feature/young-tiger-fx-final-consolidation-20261209`, built from the standalone MT5 parity branch and then corrected to preserve the website DEMO. It contains the execution pipeline and standalone EA changes, plus the root integration's route restoration and regression coverage.

The earlier stacked PRs #85 and #86 and root integration PR #87 have been closed as superseded. PR #88 is the single consolidated review candidate targeting `main`.

Do not merge #85 or #86 directly to `main` while their root integration branch has not been reviewed and tested. The root integration PR is intentionally a draft until CI, code review and the preserved website DEMO journeys are verified.

## Branch and PR disposition

| PR / branch | Disposition | Reason |
|---|---|---|
| Root integration branch / PR #87 | Closed as superseded | Its website DEMO restoration, router fixes and regression tests were carried into PR #88. |
| #85 | Closed as superseded | Broker execution ledger/recovery and MT5 DEMO runner work are included in PR #88. |
| #86 | Closed as superseded | Standalone Tiger Scheme EA, shared scalping parity and independent market-evidence gate are included in PR #88. |
| #84 `feature/broker-demo-page-cutover-20261202` | Superseded; do not merge separately | Its direct website-paper-DEMO retirement conflicts with the product requirement. Its useful broker-connected page work is retained separately, while website DEMO is restored on the root integration branch. |
| #83 `feature/mt5-disconnect-ack-guard-final-20261202` | Closed as superseded | The disconnected-terminal acknowledgement guard is already present in `main`; both regression tests have been copied into the root integration branch and are covered by its CI. |
| #67 `feature/extensible-forex-broker-adapters` | Do not merge as-is | Diverged from main and is not mergeable. Reconcile its broker/prop-firm features selectively after the root stack. |
| #66 `fix/scalping-readiness-rpcs-20261129` | Do not merge as-is | Diverged from main and is not mergeable. Compare its isolated-demo/RPC changes with current main and retain only non-duplicated, verified changes. |
| #57 `integration/portfolio-scalping-stack-20261126` | Historical checkpoint | Its integration status is dated 26 November and is not the active root for the current MT5 stack. |

Closed/superseded branches are not to be reopened merely to recover duplicate implementations. Reuse tested code where the current main or integration branch already contains the stronger implementation.

## Consolidation corrections applied to the final candidate

- Restored the website DEMO entry point and kept the website paper-trading section visible.
- Restored the independent offline practice sandbox at `/demo-sandbox.html`.
- Kept the broker-connected MT5 DEMO page at `/demo.html` as a separate route, rather than replacing the website DEMO.
- Returned website scalping navigation to its existing website DEMO panel.
- Preserved the standalone MT5 DEMO page's minimal Start Bot / Stop Bot interface; account-specific settings remain outside the trading screen.
- Retained the existing MT5 terminal disconnect guard and risk/identity safeguards.

These are branch changes only. They have not been deployed or applied to production Supabase.

## Current evidence and remaining blockers

- PR #85 CI passed at its recorded head; PR #86 CI passed at commit `8dada8dde08298447a181579bf8a0dbf0b2cf51a`.
- The #86 workflow run included unit tests, serverless syntax checks, inline page-script checks, simplified MT5 controls, worker image build and disposable PostgreSQL migration checks.
- Vercel build-rate-limit failures on #83/#84 are infrastructure/account-limit failures, not proof of a source-code test failure.
- The root integration branch changes must run their own CI after the website DEMO restoration and JavaScript correction. No root integration CI result is claimed here.
- MT5 execution remains NOT EXECUTION-READY until the server/SQL/EA lifecycle is complete and accepted on a broker DEMO terminal.
- The independent evidence provider remains unconfigured; fail-closed WAIT/NO_TRADE behaviour is required until complete signed evidence is available.
- MetaEditor compilation and broker-side MT5 terminal acceptance are still required.
- Production Supabase schema, Daraja production settlement, live provider permissions, Railway deployment and end-to-end member journeys require separate verification.

## Merge and release rules

1. Review and test the root integration branch first.
2. Resolve any main-branch conflicts and preserve website DEMO, broker DEMO and REAL isolation.
3. Review PR #85 and then PR #86 in dependency order.
4. Consolidate only verified, non-duplicated changes from #83, #66 and #67.
5. Run the full test suite and migration checks on the final combined candidate.
6. Obtain explicit approval before merging to production or deploying.
7. Never apply pending migrations to production Supabase, configure provider secrets, enable REAL trading or spend on hosting as part of an unapproved consolidation.

## Historical status note

Older sections in `PLATFORM_INTEGRATION_STATUS.md` are retained as dated historical checkpoints. Use this document and the live PR/CI state for the current branch disposition; do not treat historical branch names, test counts or capability statements as current release certification.
