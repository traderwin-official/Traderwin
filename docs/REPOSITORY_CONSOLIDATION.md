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

The intended review stack is:

1. **Root integration:** `feature/mt5-demo-runner-leases-20261204` → `main` (this branch contains the MT5 bridge, account guards, broker execution ledger, terminal pairing, worker lease, migrations and tests accumulated for the MT5 DEMO path).
2. **Execution pipeline:** PR #85, `feature/mt5-demo-scalping-execution-pipeline-20261205` → root integration branch.
3. **Standalone parity and evidence gate:** PR #86, `feature/tiger-scheme-standalone-mt5-demo-parity-20261206` → PR #85.

Do not merge #85 or #86 directly to `main` while their root integration branch has not been reviewed and tested. The root integration PR is intentionally a draft until CI, code review and the preserved website DEMO journeys are verified.

## Branch and PR disposition

| PR / branch | Disposition | Reason |
|---|---|---|
| Root integration branch `feature/mt5-demo-runner-leases-20261204` | Review as the single parent integration | Consolidates the MT5 bridge and supporting broker/risk work before the stacked execution PRs. |
| #85 | Keep stacked and draft | Adds broker execution ledger/recovery and MT5 DEMO runner work; it is not the root integration. |
| #86 | Keep stacked and draft | Adds shared scalping parity and independent market-evidence gating; it is not execution-ready. |
| #84 `feature/broker-demo-page-cutover-20261202` | Superseded; do not merge separately | Its direct website-paper-DEMO retirement conflicts with the product requirement. Its useful broker-connected page work is retained separately, while website DEMO is restored on the root integration branch. |
| #83 `feature/mt5-disconnect-ack-guard-final-20261202` | Closed as superseded | The disconnected-terminal acknowledgement guard is already present in `main`; both regression tests have been copied into the root integration branch and are covered by its CI. |
| #67 `feature/extensible-forex-broker-adapters` | Do not merge as-is | Diverged from main and is not mergeable. Reconcile its broker/prop-firm features selectively after the root stack. |
| #66 `fix/scalping-readiness-rpcs-20261129` | Do not merge as-is | Diverged from main and is not mergeable. Compare its isolated-demo/RPC changes with current main and retain only non-duplicated, verified changes. |
| #57 `integration/portfolio-scalping-stack-20261126` | Historical checkpoint | Its integration status is dated 26 November and is not the active root for the current MT5 stack. |

Closed/superseded branches are not to be reopened merely to recover duplicate implementations. Reuse tested code where the current main or integration branch already contains the stronger implementation.

## Consolidation corrections applied to this root branch

- Restored the website DEMO entry point and kept the website paper-trading section visible.
- Restored the independent offline practice sandbox at `/demo-sandbox.html`.
- Kept the broker-connected MT5 DEMO page at `/demo.html` as a separate route, rather than replacing the website DEMO.
- Returned website scalping navigation to its existing website DEMO panel.
- Corrected literal escaped newline sequences in the MT5 DEMO page's inline script so its JavaScript can be parsed normally.
- Retained the existing MT5 terminal disconnect guard and risk/identity safeguards.
- Added the standalone Tiger Scheme MT5 DEMO EA, account-bound license activation/transfer, signed independent-evidence market gate and separate strategy-decision API.
- Applied the same fail-closed market gate to website MT5 strategy decisions; automatic entries are sized to 0.25% of equity, combined bot stop-risk is capped at 2%, and all bot-owned positions/pending orders require broker-calculated risk evidence.
- Added a single broker-neutral registry for explicitly provisioned MT4, MT5 and trusted API/FIX adapters, account discovery, instrument mapping and non-secret connection requests.
- Upgraded Smart Analyst with deterministic WAIT explanations, evidence-rejection/freshness audits, real entry-trigger confirmation (completed breakout or structure break plus sweep/rejection), combined news/calendar status and H4→D1 internal confirmation.
- Added a focused website DEMO workspace: Trade DEMO opens the scalping screen directly, where only Start Bot and Stop Bot are visible; the manual terminal and legacy controls remain outside that focused view.
- Routed account-mode changes through a server-side identity-sync endpoint, preserving the isolated DEMO worker state and forcing `real_trading_enabled=false` even when a user selects REAL. Example broker codes include EXNESS_MT5, FXPRO_MT4/MT5, JUSTMARKETS_MT5 and FXPESA_MT5; names alone do not mean a connection is provisioned.
- Added prop-firm rule profiles and preflight inside this same Young Tiger FX project (not a separate product). Profiles remain pending until reviewer verification; no prop-firm order executor or REAL order capability is enabled.
- Restricted the website MT5 bridge to STOP_BOT until a broker order executor is accepted; the standalone EA is compiled separately and remains disabled by default.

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
