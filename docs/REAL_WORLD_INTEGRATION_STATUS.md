# Young Tiger FX — Real-world integration status

Checked: 2026-12-11

This record separates repository-tested work from services that are deployed, credentials that are configured, and broker actions that have been proven against a real DEMO terminal. A green unit-test run is not a broker acceptance test.

## Verified repository state

- Consolidated development branch: `feature/analyst-final-decision-output-20261211`.
- Pull request: [#94](https://github.com/traderwin-official/Traderwin/pull/94), open and unmerged.
- Functional Analyst/protocol head `04d8a2567b0d40062094cac74186fb0beed64c1d` passed the full `Traderwin checks` workflow.
- The latest PR head at this refresh is `2e4fab4b862d483bf4c14626435801eeceb96d6c`; `Traderwin checks` run #6739 completed successfully.
- The PR contains the final BUY/SELL/WAIT Analyst output, strict evidence gates, and the Node-side MT5 v2 ASCII command contract/tests.
- The v2 contract is not an order executor. The SQL claim function remains restricted to `START_BOT` / `STOP_BOT`; the command store rejects broker-mutation command types. Do not loosen either restriction until the terminal and broker lifecycle are implemented and accepted together.

## Verified hosted infrastructure

### Railway MT5 bridge

- Railway project: `Young Tiger FX DEMO Scalping Lab`.
- Environment: `demo-test`.
- Service: `mt5-multi-tenant-bridge`.
- Domain: `https://mt5-multi-tenant-bridge-demo-test.up.railway.app`.
- Latest direct Railway inspection: deployment `ca7461a4-b0cc-4bdc-8064-940042b38899` is `SUCCESS`; one replica is configured in `iad`; no staged service changes. The service config lists `MT5_COMMAND_QUEUE_ENABLED`, `MT5_MULTI_TENANT_MODE`, `NODE_ENV`, `PORT`, `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_URL` (values were not read).
- Latest deployed commit: `71bfeaeae269c571ba1bc9b9f4e6a5a73e1e3d23` on `main` (2026-12-02), not PR #94's head.
- The deployed service's health check is `/healthz`. This proves service health only; it does not prove an MT5 terminal is paired or connected.
- The current Railway service configuration is a single replica with 0.1 vCPU / 250 MB and no persistent volume. Do not increase resources or add paid services without an explicit budget decision.
- The website multi-tenant pairing feature remains disabled. Do not issue member pairing tokens until the bridge deployment, database state, terminal and account identity have been verified together.

### Vercel

- Team plan is Hobby.
- Vercel's PR bot reported a READY Preview for `traderwin-naq2` at `https://traderwin-naq2-git-feature-analyst-final-de-917502-young-tiger1.vercel.app`, associated with the functional PR head `2e4fab4b862d483bf4c14626435801eeceb96d6c` before the later documentation-only commit `45c978c02a1f4faaf82be0cad56445f6ee8b965d`.
- The `traderwin` project and a later `traderwin-naq2` deployment attempt also returned the 100-deployments-per-24-hours quota error. The combined commit statuses remain failed because of those Vercel project checks; a READY preview for one project does not mean both projects or the latest documentation-only SHA were deployed.
- No production deployment or alias change was made. Verify the Preview's deployed SHA before application acceptance. Do not target Production.

## Smart Analyst external data

The existing Analyst integrates market candles/quotes, multi-timeframe structure, market-intelligence quality gates, GDELT news context, calendar risk, independent gold reference, official macro sources and the signed independent-evidence adapter.

The signed adapter's required configuration is documented in `docs/ANALYST_EXTERNAL_EVIDENCE_SETUP.md`. Its endpoint, bearer token, HMAC secret, three-source allowlist and spread threshold must be configured as server-side Preview variables and tested with real, timestamped provider responses. Never commit secrets or send them in chat. Until the response signature, freshness, source uniqueness, calendar/news clearance and spread are verified, the corresponding statuses remain UNKNOWN and the Analyst must return WAIT. Public-source integrations do not imply that every feed is currently healthy.

## MT5 execution: separate products, separate acceptance

**Standalone Tiger Scheme EA:** Source inspection confirms the existing `mt5/Experts/TigerSchemeAI.mq5` already contains native MT5 market-entry, ticket-specific close, SL/TP modification, broker deal-history reconciliation, and shared-strategy decision-gate code. It requires a license-bound DEMO account and a non-production HTTPS license/decision endpoint. This is meaningful implementation already present—not a reason to rebuild it. However, source inspection is not MetaEditor compilation or broker acceptance. Its inputs, endpoint responses, exact broker symbol specifications, and full restart/partial-fill/rejection cases still need validation on the user's Windows MT5 DEMO terminal. Do not claim it is ready to trade until that test passes.

**Website bridge EA:** `mt5/Experts/YoungTigerBridge.mq5` remains a telemetry/control and protection sidecar. Its current v1 SQL/Node command path is limited to START/STOP controls; the separate v2 Node encoder/decoder is not wired to terminal execution. The deployed Railway commit predates PR #94. The website bridge therefore still does not submit strategy-driven market orders.

The website bridge does not yet provide a complete executable v2 lifecycle:

1. Implement the MQL5 v2 parser and durable replay journal.
2. Revalidate the logged-in DEMO account, exact broker symbol, tick/volume specification, quote, margin, stops/freeze levels, spread, risk budget and kill switch inside the terminal immediately before every action.
3. Implement broker-side market entry, ticket-scoped close/cancel and protection modification using trade-server retcodes and post-action inventory/deal verification.
4. Add a durable server outbox/claim/ack lifecycle for v2 commands, with DEMO-only database constraints, idempotency, expiry, account scoping and UNKNOWN-timeout reconciliation.
5. Verify APPLIED only from broker-confirmed deals and a fresh terminal snapshot; never trust a terminal assertion alone.
6. Add MQL5 compilation/MetaEditor validation and PostgreSQL migration/rollback tests to CI.
7. Test the complete lifecycle on a paired broker DEMO account: accepted, filled, rejected, partial fill, cancel, SL/TP modification, close, timeout, duplicate delivery, restart, stale quote, disconnect and kill switch.
8. Keep website Start Bot disabled until every gate above passes.

The scalping contract remains one full-position SL and one final TP per position, no TP1/TP2/TP3 partial exits, independent position tracking, and a maximum of 15 concurrent DEMO positions only when broker/account limits and risk checks permit. The requested 15 is a ceiling, not a target.

## User-side dependencies for final acceptance

- A Windows laptop with MT5 and MetaEditor available to compile and run the EA.
- One broker DEMO account, exact broker server/login, account currency and exact gold symbol from that terminal. Broker passwords must remain inside MT5 and must never be sent to ChatGPT or stored in the website.
- The user must pair that DEMO terminal through the approved website flow after the bridge deployment and pairing gate are reviewed.
- Trusted evidence-provider endpoint and credentials, or a chosen public data source with a verifiable signed aggregator contract.
- A Vercel Preview build of the exact PR head after the deployment quota clears.

## Non-negotiable release boundary

- Website paper DEMO and broker-connected MT5 DEMO are distinct; do not label one as the other.
- No broker order submission is enabled by the v2 encoder/decoder.
- REAL account linking, REAL order execution, production merge/deploy and live aliases remain locked pending separate explicit approval.
- Never mark a provider, terminal, broker or order lifecycle as verified based only on a saved setting, a green health check, a mock test or an HTTP 202 acknowledgement.


## Latest infrastructure recheck — 2026-12-11

- GitHub PR #94 remains open, draft and unmerged. Functional head `2e4fab4b862d483bf4c14626435801eeceb96d6c` has `Traderwin checks` run #6739 completed successfully. A later documentation-only commit `45c978c02a1f4faaf82be0cad56445f6ee8b965d` updated this status file; no workflow run was returned for that docs-only SHA at the time of this refresh.
- Railway `demo-test` service config was re-read directly. The only deployed Railway deployment remains the successful 2026-12-02 deployment from `71bfeaeae269c571ba1bc9b9f4e6a5a73e1e3d23`; it is not the current PR head. No staged Railway changes exist.
- Railway still has one small replica (0.1 vCPU / 250 MB), no persistent volume, and no resource changes were staged. No paid upgrade was made.
- This refresh did not read environment-variable values, rotate secrets, pair a terminal, submit broker orders, or deploy the PR. The READY Vercel Preview was reported by the PR bot; its exact deployed SHA must be checked before treating it as acceptance of the latest docs-only commit.

## Concrete acceptance sequence when the laptop and provider are available

1. **Preview first:** create a single Vercel Preview for the exact PR head after the Hobby deployment allowance resets. Confirm its deployed commit SHA before testing. Do not merge or deploy Production.
2. **Provider readiness:** configure the five Analyst evidence settings in Preview only. Use the signed aggregator contract in `docs/ANALYST_EXTERNAL_EVIDENCE_SETUP.md`; verify source uniqueness, HMAC, timestamps, calendar/news completeness and spread. Test invalid signature and stale/incomplete responses and confirm WAIT.
3. **Standalone DEMO EA:** compile `TigerSchemeAI.mq5` in MetaEditor; require zero errors and warnings. Confirm terminal is USD DEMO and hedge mode, exact login/server binding, exact gold symbol, WebRequest allowlist, and valid non-production endpoints. Keep risk inputs at or below the server policy.
4. **Execution scenarios:** on DEMO only, test no-signal WAIT, valid signal, broker rejection, partial fill, full fill reconciliation, duplicate/timeout recovery, SL/TP validation, per-ticket close, restart, stale quote, disconnection, daily-loss halt and profit-giveback protection. Confirm every fill and close in MT5 Trade/History, not merely the EA status text.
5. **Website bridge separately:** do not pair member accounts or enable Website Start Bot until the v2 terminal parser, durable replay journal, server outbox, SQL claim/ack, broker-side executor, reconciliation, MetaEditor/SQL CI and paired DEMO scenarios are completed.
6. **Release decision:** preserve website paper DEMO as paper-only; keep website broker execution and REAL locked. Production merge/deploy requires a separate explicit approval.


## Consolidated recheck — 2026-12-11 20:04 EAT

This section supersedes any earlier statement above that says the latest PR check is still pending or that the documentation-only head has no workflow result.

- Current inspected branch: `feature/analyst-final-decision-output-20261211`.
- Pre-documentation-update functional head inspected: `7ceca09b03f7e129d301d622d84da029f68e0c35`.
- GitHub Actions workflow run #6743 (run ID `48831631182`), `Traderwin checks`, completed with conclusion `success` for that functional head. The status-document correction itself is a docs-only commit (`330636096353f627b274382b2be47b70079d2bc3`); no workflow run was returned for that docs-only commit.
- PR #94's changed-file inventory was rechecked: 11 files covering the final Analyst decision output, evidence setup/acceptance documentation, and the MT5 v2 wire protocol/tests.
- The v2 Node protocol remains a tested serialization contract only. It is not connected to the website command claim path, MQL5 terminal parser, broker executor, or broker-confirmed reconciliation. The website broker-order execution gap is therefore still open.
- The standalone EA source still contains a native MT5 order path, but no MetaEditor compile or paired broker DEMO acceptance was performed in this recheck. It is not being represented as broker-verified.
- Railway remains on its previously inspected 2026-12-02 deployment, not this PR head. No Railway deployment, resource change, secret read/rotation, or paid upgrade was performed.
- Vercel deployment quota/Preview SHA verification remains an external acceptance dependency. No Production deployment, merge, or alias change was performed.
- External signed evidence provider credentials and live provider responses remain unverified; the Analyst must continue to fail closed to WAIT when required evidence is UNKNOWN.

The successful workflow validates repository checks only. It does not substitute for Vercel Preview acceptance, MetaEditor compilation, a paired MT5 DEMO terminal, or broker-side order evidence.


## Execution-path audit — 2026-12-11

A second source-level audit traced the actual multi-tenant Railway entry point and terminal protocol, not only the legacy single-account server:

- `services/mt5-bridge/multi-tenant-server.js` is the multi-tenant bridge implementation. It authenticates each terminal binding, accepts broker heartbeat/snapshot telemetry, exposes account/market data, and supports the existing ASCII v1 command poll/ack routes when explicitly enabled.
- The ASCII v1 route emits only `YTMT5CMD1` control records. `services/mt5-bridge/ascii-command-protocol.js` supports only `START_BOT` and `STOP_BOT`; the terminal EA's current parser is likewise v1. The SQL migration `202612080001_mt5_stop_only_until_order_executor.sql` intentionally makes only `STOP_BOT` claimable and cancels queued/delivered legacy `START_BOT` commands.
- The v2 order-mutation serializer in `execution-command-protocol.js` is a separate, unconnected contract. It is not imported by the multi-tenant server and is not parsed by `YoungTigerBridge.mq5`. It must not be mistaken for an executable order path.
- The durable broker request ledger migration `202612030004_broker_execution_request_ledger.sql` exists, but a table/ledger alone does not provide an MT5 broker executor or safe terminal-side replay/reconciliation. Do not enable order commands from this migration alone.
- `TigerSchemeAI.mq5` is the standalone strategy EA and is distinct from the website bridge EA. Its strategy call, risk checks and native MT5 order-send path are present in source; it remains single-chart-symbol (`_Symbol`) and DEMO/USD/hedging-account constrained. Multi-symbol orchestration is not currently established by this source audit.
- The website bridge's current health contract explicitly reports `orderSubmissionEnabled: false`. Keep that truthful until a separately versioned MQL5 executor, durable journal, server-side outbox/claim/ack, broker deal/position reconciliation, and paired DEMO acceptance all pass.

This audit changes no execution flags and introduces no order-capable migration. The next safe code milestone is a coordinated v2 release across SQL, command store, multi-tenant server, terminal parser/executor, and CI—not a partial toggle of the serializer.

## Superseding coordinated execution recheck — 2026-12-11 21:00 EAT

This section supersedes earlier statements in this historical audit that the
website V2 terminal parser/executor is not connected. Those statements
describe the pre-PR-#95 source state.

### Current repository source state

- Current coordinated branch: `feature/mt5-broker-execution-release-20261211`.
- PR #94 remains the draft Analyst/base branch. PR #95 is stacked on PR #94,
  remains draft/open/unmerged, and contains the coordinated website execution
  work.
- PR #95 head at this recheck: `d7f3fc5bc7fd321c20cd0d70694543d336b739ed`.
- Website bridge source now imports the V2 execution protocol, polls the
  authenticated V2 command endpoint, parses market-entry/close/protection
  records, applies DEMO/account/symbol/quote/spread/volume/stops/margin/risk
  checks, writes durable PENDING journal records, and attempts broker-history
  reconciliation before any replay. The server-side outbox, claim, delivery,
  acknowledgement and broker-evidence verification paths are also connected
  in source.
- The authenticated server-side strategy cycle reuses the shared scalping
  engine and independent market-risk gate, then performs admission and
  idempotent durable enqueue. All execution feature switches remain false by
  default and the emergency stop remains active by default.
- The standalone EA retains its native broker order path and has the same
  configured 0.50% per-entry, 2.00% aggregate risk, 2.00% daily-loss and
  15-exposure ceilings. It remains a single-chart-symbol EA, not a proven
  multi-symbol manager.
- Broker-prefixed gold symbol normalization received a regression fix.
- Historical paragraphs above are retained as audit history, not as the
  current implementation status.

### Automated validation and real-world limits

- Commit `6144cd70748e937849186723d635857977fcb086` passed the Node.js test
  workflow and both push and pull-request Traderwin checks workflows.
- Commit `d7f3fc5bc7fd321c20cd0d70694543d336b739ed` completed all three
  validation runs successfully: Node.js tests run #5862 and Traderwin checks
  runs #7088 (push) and #7089 (pull request). The full checks passed 1,221
  tests, JavaScript/inline syntax checks, simplified DEMO controls, worker
  image build, disposable PostgreSQL migration/integration and legacy
  M-Pesa compatibility. Later commits are documentation-only and have no
  workflow runs; they do not alter executable code.
- These checks do not compile MQL5. MetaEditor compilation of both EAs and
  paired USD DEMO broker acceptance remain outstanding.
- The Railway deployment remains the older 2026-12-02 build, not this PR
  head. No deployment or resource change was made.
- External signed evidence-provider credentials/responses are not configured
  or verified. Missing/stale evidence must continue to produce WAIT.
- Partial fills/closes, exact pending-order cancellation, and ambiguous broker
  outcomes remain fail-closed and require broker-side acceptance. No blind
  resubmission is permitted.
- Vercel Preview/production status is not a broker acceptance result. No
  Production deployment, hosted migration, paid upgrade, REAL unlock or live
  order is authorized or performed.

### Current user-side completion dependency

The remaining tests that cannot be truthfully completed remotely require the
Windows laptop with MetaEditor and a paired USD MT5 DEMO account. The text-only
acceptance steps are consolidated in
`docs/mt5-website-demo-acceptance.md`. Do not ask the user for screenshots
or secrets; exact non-sensitive MetaEditor/Experts/Journal text is sufficient.
