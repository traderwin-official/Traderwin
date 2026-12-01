# Young Tiger FX — Vercel Release Manifest

**Purpose:** single running record of changes intended for the next coordinated Vercel release. This file is a release ledger, not deployment authorization.

## Release policy

- Keep all work on the development branch and consolidate into one reviewed release.
- Do not merge to the production branch, deploy production, run production migrations, or enable REAL order execution without the user's explicit release approval.
- Keep Vercel + Supabase as the hosting architecture. Do not migrate to Cloudflare or Oracle.
- Do not incur paid plan or infrastructure charges to clear build limits without approval.
- Deploy only after CI, preview smoke tests, Supabase migration review, and DEMO/REAL separation checks pass.
- Website DEMO remains paper-only. REAL remains locked and broker execution disabled until separately approved.

## Current release source

- Repository: `traderwin-official/Traderwin`
- Development branch: `feature/extensible-forex-broker-adapters`
- Consolidation PR: https://github.com/traderwin-official/Traderwin/pull/67
- Latest functional UI commit recorded: `edf9231c7649129c620695a2085a52f2127cded8` (the release-manifest edits are committed separately on the same branch).
- Production URL (do not change until approved): https://traderwin-naq2.vercel.app/

## Included workstreams

### AI Market Analyst
- Deterministic research-first analysis with timestamped source audit and technical/fundamental/market-quality context.
- Multi-timeframe confirmation; misalignment or unavailable higher timeframe returns WAIT.
- Combined news/calendar status: CLEAR only when both feeds explicitly report CLEAR; BLACKOUT from either blocks; missing/unknown remains UNKNOWN.
- Validates fresh Deriv bid/ask, positive ATR and positive directional stop/target prices.
- Analyst trade plan now supplies Entry, Stop Loss, TP1 (1.5R), TP2 (2R), TP3 (3R) for BUY/SELL.
- Consolidated recommendation contract: `recommendation.action` is BUY, SELL, or WAIT. Entry/SL/TP1/TP2/TP3 are populated only when the market-intelligence gate approves the same direction and all levels are valid; otherwise WAIT with null levels.
- Analyst dashboard output renders the final gated decision prominently as BUY/SELL with Entry, Stop Loss, TP1, TP2 and TP3, or WAIT with levels withheld.
- AI commentary remains explanatory only; it cannot change direction, confidence, levels, risk, or execution authorization.
- Research output never authorizes orders.

### Analyst evidence-adapter readiness (open functional blocker)
- The runtime analyst handler currently submits the Deriv technical candidate to the confluence gate without additional attested directional evidence.
- The gate intentionally requires multiple categories and independent provider sources; MTF candles from the same Deriv feed, calendar status, news-risk status and the XAUUSD discrepancy reference must not be relabelled as independent directional signals.
- Consequently, the current live analyst route is expected to return WAIT until genuine server-side, timestamped and instrument-matched evidence adapters for the required price-action/liquidity and independent corroboration categories are integrated.
- Do not weaken minimum source/category thresholds or synthesize directional signals merely to produce BUY/SELL output. Add adapters only with verifiable provenance, freshness, symbol mapping and tests.
- Release verification must explicitly confirm that missing/unavailable adapters continue to force WAIT and that valid independent evidence can pass only when every gate condition is satisfied.

### Strategy and market structure
- Liquidity-sweep continuation pattern can qualify after directional displacement without requiring an additional consolidation/retest, subject to the existing trend/structure conditions.
- Recent range extremes can provide clearly labelled developing support/resistance when confirmed pivot clusters are absent.
- Existing anti-chase, multi-timeframe and risk filters remain in place.

### Broker architecture and account safety
- Extensible broker adapter registry and server-side bridge contracts for supported MT4/MT5 and separately implemented official API/FIX adapters.
- Broker/server-specific symbol mapping; no assumption that similarly named symbols are equivalent.
- DEMO and REAL workspaces remain separated.
- REAL remains read-only/locked pending separate account authorization and release approval. Broker examples are architecture/configuration examples, not proof that each broker is connected or tested.

### DEMO history and scalping safety
- Nairobi-day history display reset is history presentation only; it must not cancel pending entries, close/edit open positions, alter balance, or delete ledger/audit records.
- Scalping remains an optional strategy inside Young Tiger FX, DEMO paper-only, with independent position management and no TP1/TP2/TP3 partial exits.
- Worker deployment success does not mean a session is active or that trades have executed.

## Recorded code commits

The current PR branch also contains the earlier broker, DEMO-history, scalping, and analyst work. Recent analyst/strategy commits recorded in this conversation include:

- `161f795d7c28133c7229906c10772fc66a45029c` — sweep-continuation logic/tests.
- `ede0626fb1eb0b03ab1c256225e7c6970c8f3d61` — support/resistance range fallback.
- `a500043ee82f3df301dff235a42eb0ec69e38097` — support/resistance fallback tests.
- `db00aa76e1bbd272e7077f96c10750ef210181bb` — analyst trade-plan validation.
- `7e124be5408e51b08a402923803231d0b4fe80bd` — analyst trade-plan validation tests.
- `51399f5d98f534927bb9f40be35af34b98dae2bd` — combined market-risk helper.
- `a8eaa3e7e829f1ec705180f6d9e6d50e6fbfcbfa` — analyst handler uses combined market-risk status.
- `892b78ca5cdce57a3f6634acbca853dd3eace79e` — market-risk regression tests.
- `5d6f5f0608fc08971d59102890c5c736f193fdc9` — add TP3 and 3R target to analyst plan.
- `f79434e7b15e9b06c23bfdc7ecd75aba2fc6b8dc` — TP3 and WAIT plan tests.
- `4911c06a81eca8ae76a8d8ba72745d68cb4a0199` — suppress trade levels when gate returns WAIT.
- `fe59f6c2d867f1a2ea8bdfa64ff21aa3cf6ef73d` — explicit gated recommendation in research summary.
- `8be69f8ed46cc651da1ba6a3e2f419d22d99f9ec` — recommendation contract regression tests.
- `edf9231c7649129c620695a2085a52f2127cded8` — Analyst UI displays the final BUY/SELL levels or WAIT decision.

## Release blockers / verification queue

- [ ] Run full Node test suite against the latest branch head.
- [ ] Obtain fresh GitHub Actions CI results for the latest commits.
- [ ] Clear Vercel build-rate limit; current Vercel status is failing with the account build-rate-limit page. Do not purchase an upgrade without approval.
- [ ] Produce a Vercel preview from the exact release candidate commit.
- [ ] Smoke-test signup/login, dashboard navigation, charts/market data, Analyst BUY/SELL/WAIT response rendering, DEMO paper trading, history, bot controls, broker setup, and payments.
- [ ] Verify Analyst JSON/UI shows exactly Entry, Stop Loss, TP1, TP2, TP3 for approved directional plans, and WAIT with no levels when gated or incomplete.
- [ ] Verify no endpoint can place REAL orders; verify REAL remains locked.
- [ ] Review any pending Supabase migrations and confirm no destructive history/balance/audit changes.
- [ ] Confirm Railway DEMO worker health separately; do not treat deployment as proof of trading activity.
- [ ] User gives explicit approval for merge and production deployment.

## Deployment record

No production merge or deployment has been authorized or performed for this release candidate. Update this section only with the exact approved commit SHA, deployment URL, migration result, smoke-test result, and rollback reference after an approved release.

## Analyst price-ladder direction validation — 2026-11-30

- Hardened the consolidated recommendation contract: a BUY requires positive, strictly ordered levels (SL < Entry < TP1 < TP2 < TP3); a SELL requires TP3 < TP2 < TP1 < Entry < SL.
- A direction-matched but inverted or out-of-order price ladder now produces WAIT with all levels withheld, even if every supplied price is positive.
- Added regression coverage for invalid BUY stop placement, invalid SELL target ordering and a valid SELL ladder.
- This is research-output validation only. It does not authorize order execution or change broker permissions.
- Fresh GitHub Actions verification is pending for this commit. Vercel preview remains constrained by the linked project's build-rate limit; no merge or production deployment is authorized.
- Added a response-shape regression test proving the API returns the consolidated recommendation at the top level and the dashboard reads that same envelope while rendering the final decision.

## Analyst gate-decision defense in depth — 2026-11-30

- Consolidated recommendations now require the explicit gate decision `SIGNAL_READY_FOR_RISK_GATE` in addition to matching BUY/SELL direction, complete positive levels and correctly ordered stop/targets.
- A malformed or inconsistent gate payload (for example `decision: NO_TRADE` with `direction: BUY`) is forced to WAIT with null levels.
- Updated valid BUY/SELL fixtures to use the actual market-intelligence gate decision and added a regression test for contradictory gate output.
- This remains research-only and does not authorize execution.
- WAIT status metadata now also reports `NO_APPROVED_DIRECTION` whenever the explicit gate decision has not passed, including contradictory BUY/SELL payloads.
- Corrected the price-ladder regression fixtures so invalid BUY/SELL ladders are evaluated after a valid passing gate, ensuring those tests exercise the ladder validator rather than failing earlier at the gate.
