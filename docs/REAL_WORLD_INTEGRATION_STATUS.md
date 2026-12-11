# Young Tiger FX — Real-world integration status

Checked: 2026-12-11

This record separates repository-tested work from services that are deployed, credentials that are configured, and broker actions that have been proven against a real DEMO terminal. A green unit-test run is not a broker acceptance test.

## Verified repository state

- Consolidated development branch: `feature/analyst-final-decision-output-20261211`.
- Pull request: [#94](https://github.com/traderwin-official/Traderwin/pull/94), open and unmerged.
- Functional Analyst/protocol head `04d8a2567b0d40062094cac74186fb0beed64c1d` passed the full `Traderwin checks` workflow.
- This real-world status document was added in commit `466ba249342ca085ee49e9ff541e06a04979ed50`; its follow-up `Traderwin checks` run #6737 was still in progress when this status was refreshed.
- The PR contains the final BUY/SELL/WAIT Analyst output, strict evidence gates, and the Node-side MT5 v2 ASCII command contract/tests.
- The v2 contract is not an order executor. The SQL claim function remains restricted to `START_BOT` / `STOP_BOT`; the command store rejects broker-mutation command types. Do not loosen either restriction until the terminal and broker lifecycle are implemented and accepted together.

## Verified hosted infrastructure

### Railway MT5 bridge

- Railway project: `Young Tiger FX DEMO Scalping Lab`.
- Environment: `demo-test`.
- Service: `mt5-multi-tenant-bridge`.
- Domain: `https://mt5-multi-tenant-bridge-demo-test.up.railway.app`.
- Railway reports the service online with one of one replicas running, no active warnings/critical notifications, and no pending changes.
- Latest deployed commit: `71bfeaeae269c571ba1bc9b9f4e6a5a73e1e3d23` on `main` (2026-12-02), not PR #94's head.
- The deployed service's health check is `/healthz`. This proves service health only; it does not prove an MT5 terminal is paired or connected.
- The current Railway service configuration is a single replica with 0.1 vCPU / 250 MB and no persistent volume. Do not increase resources or add paid services without an explicit budget decision.
- The website multi-tenant pairing feature remains disabled. Do not issue member pairing tokens until the bridge deployment, database state, terminal and account identity have been verified together.

### Vercel

- Team plan is Hobby.
- A direct Preview creation request for PR #94's exact functional head was rejected because the team exceeded the 100-deployments-per-24-hours allowance; Vercel instructed a 24-hour wait.
- The latest READY `traderwin-naq2` branch preview found during the check is commit `5c11480f61d579f066df1b023d3634322c5b5cf6`, which is older than the PR head. It is not evidence that PR #94's current head is deployed.
- No production deployment or alias change was made.
- After the deployment limit clears, create one Preview for the exact PR head and verify the build and application. Do not target Production.

## Smart Analyst external data

The existing Analyst integrates market candles/quotes, multi-timeframe structure, market-intelligence quality gates, GDELT news context, calendar risk, independent gold reference, official macro sources and the signed independent-evidence adapter.

The signed adapter's required configuration is documented in `docs/ANALYST_EXTERNAL_EVIDENCE_SETUP.md`. Its endpoint, bearer token, HMAC secret, three-source allowlist and spread threshold must be configured as server-side Preview variables and tested with real, timestamped provider responses. Never commit secrets or send them in chat. Until the response signature, freshness, source uniqueness, calendar/news clearance and spread are verified, the corresponding statuses remain UNKNOWN and the Analyst must return WAIT. Public-source integrations do not imply that every feed is currently healthy.

## MT5 execution: still not accepted

The current deployed Railway commit predates PR #94 and is not a broker execution release. The current repository state also does not yet provide a complete executable v2 lifecycle:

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
