# Young Tiger FX — production readiness and broker integration policy

## Project continuity
Young Tiger FX is the public brand of the existing Traderwin codebase. Keep the same GitHub repository, Supabase project, Vercel project, authentication users and database. Do not create a replacement project or database.

## Verified codebase status at this audit
- Static HTML dashboard with TradingView chart embed, risk calculator, authentication and account-mode onboarding.
- Tiger AI marketing/interface section is present; it is not yet a connected AI inference service.
- The integration branch contains a continuous DEMO-only paper scalping worker with a persistent Deriv public quote feed, lease-fenced paper-trade entry/exit, portfolio risk controls and recovery logic. It is not deployed to Railway and does not submit live broker orders. A production REAL execution engine is not approved or implemented.
- Deriv OAuth start/callback code verifies and sanitizes the provider-returned account list, stores encrypted access tokens server-side, and supports explicit DEMO account selection. The integration branch now marks a connection healthy only when the selected DEMO account is still present and active in the verified account list and the authorization token is unexpired. OAuth connection is not equivalent to working broker order execution.
- No completed MetaTrader 5 bridge or general broker adapter is present.
- Existing payment callback code is not a complete, verified M-Pesa checkout and entitlement lifecycle.
- A prior database migration exists for trader profiles. Do not assume every later requested table or migration has been applied; reconcile schema against Supabase before executing new SQL.

## Broker compatibility policy
A broker can only be connected where it provides a documented and permitted integration path, the account type supports the requested actions, and the broker permits automated trading for that customer and jurisdiction. There is no universal connector that safely works with every broker.

| Integration family | Intended support | Current status |
|---|---|---|
| Deriv | Official OAuth/API where account and scopes allow | OAuth scaffold exists; account identity, token lifecycle, demo order flow and reconciliation remain incomplete |
| MetaTrader 5 | Broker-authorized Expert Advisor/terminal bridge or approved API | Not implemented; requires a separately operated, secured bridge and broker-specific validation |
| REST/WebSocket brokers | Per-broker official API adapter | Future adapter family; each broker requires its own documented adapter |
| FIX/API institutional brokers | Contracted FIX/API connection | Only after written broker approval, credentials, certification and operational controls |
| Browser-only/manual brokers | No scraping or credential automation | Not supported unless an official permitted API becomes available |

Never collect a user's broker password, bypass broker controls, scrape private web sessions, reverse-engineer undocumented endpoints, or imply that a broker's general API access automatically permits third-party commercial bot operation.

## Broker-neutral integration target

Young Tiger FX is designed for extensible broker coverage, not a hardcoded shortlist. Each provider must use its own official, documented adapter and pass a provider-by-provider permission review. A broker is not automatically eligible because it offers MT5, an API login or public market data: the broker's current terms must permit the requested automated and, where applicable, third-party commercial use for the customer's account and jurisdiction. Unsupported or unclear permissions remain blocked. Browser scraping, private-session automation, undocumented endpoints and credential/rate-limit circumvention are prohibited.

The normalized adapter contract and onboarding/approval workflow are specified in [BROKER_NEUTRAL_ADAPTER_ARCHITECTURE.md](BROKER_NEUTRAL_ADAPTER_ARCHITECTURE.md). The platform must expose only each provider's explicitly approved capabilities; unsupported order types or account modes are rejected before dispatch. A provider acknowledgement is not a fill: broker-side order/deal evidence and reconciliation are required.

## Required controls before any live execution
1. Broker-by-broker permission and jurisdiction review; record API terms, permitted account types, instruments, order types, rate limits and approval evidence.
2. User-owned broker authorization with least-privilege scopes; encrypted tokens at rest, rotation/revocation, access logs and no secrets in browser code.
3. Demo-only integration tests, order lifecycle reconciliation, idempotency keys, duplicate-order prevention and recovery after timeouts/restarts.
4. Server-side hard limits: maximum order size, leverage/exposure, per-trade risk, daily loss, open positions, instrument allowlists, price deviation and trading-session rules.
5. Independent kill switch, stale-price protection, connection-loss handling, market-halt handling, margin checks and fail-closed behaviour.
6. Persistent audit records for signals, model/version, inputs, decisions, approvals, requests, broker responses, fills, cancellations and operator actions.
7. User consent and clear disclosures of strategy behaviour, fees, conflicts, data sources, execution model, slippage and loss risks.
8. Independent security review, penetration testing, disaster recovery and signed release approval before real-money use.

A dashboard toggle, subscription payment or broker login must never by itself activate live trading. DEMO and REAL records, credentials, positions and balances must remain separate. Real mode remains disabled until the complete server-side approval workflow passes.

## Regulatory note
No software build can certify itself as compliant with every broker, regulator or country. The legal position depends on the services actually provided (software, signals, advice, portfolio management, order routing or execution), the operator's role, customer locations and broker agreements. Obtain qualified legal/compliance review before offering live execution or personalized investment advice in each target market. In Kenya, review the Capital Markets Act and the Capital Markets (Online Foreign Exchange Trading) Regulations, 2017, and consult the CMA where the business model may fall within a regulated activity. In other jurisdictions, map applicable rules before onboarding residents.

For example, the FCA's algorithmic-trading rules require resilient systems, limits, prevention of erroneous orders, continuity, testing and monitoring for firms within scope. ESMA's MiFID II Article 17 likewise sets systems, risk-control, testing and recordkeeping requirements for covered investment firms. These are useful engineering benchmarks, not a blanket licence or a statement that every retail user is regulated as an investment firm.

## Current release decision
**Not approved for live automated trading.** Keep all bots OFF by default and demo-only until the above controls and broker-specific approvals are implemented and independently tested. Marketing must not claim guaranteed profits, universal broker compatibility, regulatory approval or completed AI execution.


## 2026-11-14 implementation update
- Public dashboard header/footer legacy logo text corrected to Young Tiger FX.
- Deriv OAuth request now asks for `trade account_manage` scopes. The registered Deriv OAuth application must permit these scopes.
- Added migration `202611140001_platform_foundation.sql` for missing platform data structures using `CREATE TABLE IF NOT EXISTS`, indexes and row-level security. Existing tables are not dropped or overwritten.
- Live execution remains blocked. This update does not create a working bot worker, Deriv OTP/WebSocket order lifecycle, MT5 bridge, or verified payment settlement.



## 2026-11-26 original automated-strategy hardening (integration only)
- The original non-scalping DEMO auto strategies now request an independent next-higher timeframe (M5→M15, M15→H1, H1→H4); H4 is explicitly the highest supported timeframe and is not described as having independent higher-timeframe confirmation.
- New entries are blocked when the higher-timeframe EMA 9/21 direction disagrees with the selected strategy direction, or when the live entry quote is more than 0.75 ATR beyond the completed signal candle (anti-chase guard).
- After a closed BOT DEMO loss, the worker applies a 30-minute entry cooldown; after two or more consecutive closed BOT losses, it applies a 120-minute cooldown. Existing open positions continue to be managed; cooldown only prevents new entries.
- These filters are conservative hypotheses, not proof of profitability. They require instrument/timeframe backtesting with spread, slippage and execution costs, followed by extended DEMO forward testing. Do not increase risk or claim expected returns.
- The Market Analyst checkpoint remains research-only and deterministic: next-higher-timeframe technical agreement, Deriv bid/ask indicative plans, BiQuote calendar blackout, instrument-aware GDELT adverse-news context and XAUUSD independent XAUS reference comparison. GDELT absence is not CLEAR; the analyst's news gate remains fail-closed. It is not yet connected to a generative AI inference provider.
- No production migration, deployment, or REAL trading action is included in this integration work.

## 2026-11-26 integration-branch validation update
- The integration branch contains optional independent strategies; Quantum Scalping remains a DEMO paper strategy and does not replace manual trading or other platform strategies.
- DEMO paper scalping uses a continuous Deriv public quote feed, lease-fenced server-side paper execution, atomic batch entry, idempotent recovery, stale-feed safeguards and full-position stop-loss/final-take-profit exits.
- DEMO manual and bot positions share a portfolio capacity limit while manual positions remain outside bot management unless the account owner separately grants the relevant permissions.
- Deriv connection health now requires both an unexpired authorization token and a matching active DEMO account in the provider-verified account list. REAL account metadata does not unlock REAL trading.
- Latest integration CI at this checkpoint passed 577 tests, dashboard script checks, worker image build and disposable PostgreSQL DEMO/portfolio migration validation, including authenticated user-scoped account-mode profile reads. This is branch validation only; it is not a production deployment or live-broker certification.
- Vercel preview builds are currently blocked by the account build-rate limit. Do not upgrade the plan or incur costs to bypass it without explicit approval.
- M-Pesa settlement is still not production-certified. The integration branch now adds a service-role-only transactional entitlement RPC and permanent per-payment-order ledger so duplicate and historical callbacks cannot extend a subscription twice; PostgreSQL replay tests are included in CI but must pass before this is considered validated.
- A broker-authorized MT5 bridge, independent AI inference service, production operational review and all REAL execution approvals remain outstanding.
- The M-Pesa callback permits a previously verified PAID order to retry subscription fulfilment after payment-state recovery; fulfilment now delegates to the atomic database transaction rather than a separate client-side upsert.
- Authenticated members' payment-status polling also retries fulfilment for their own PAID order, providing a recovery path if the provider callback was acknowledged while entitlement activation was temporarily unavailable.
- The payment UI keeps a verified PAID order retryable until entitlement activation succeeds, rather than disabling the recovery action prematurely.
- MT5 DEMO adapter hardening now enforces DEMO-only account snapshots, fresh non-future quote timestamps, verified USD valuations and strict position identity/instrument validation. Bridge close requests are disabled by default and require an explicit DEMO-only server configuration. The actual terminal bridge, account verification, server credentials and end-to-end MT5 tests remain outstanding.

- Dashboard mode-profile reads explicitly authenticate the current user and scope the DEMO/REAL preference query to that user's row, avoiding ambiguous profile reads across accounts.


## Market analyst research upgrade (2026-11-26)

- Authenticated market analysis compares the selected completed-candle timeframe with the next higher supported timeframe: M5→M15, M15→H1, H1→H4. H4 cannot claim higher-timeframe confirmation with the currently supported Deriv candle feed.
- The candidate direction is forced to WAIT unless the higher timeframe independently agrees.
- Indicative plan levels use the actual Deriv ask for BUY and bid for SELL, a 1.5×ATR stop distance and 1.5R/2R targets. If provider bid/ask is absent, stale, future-dated or invalid, no levels are fabricated.
- Candidate technical score is distinct from the final market-intelligence gate. Missing independent evidence, spread limits, or verified news status keep the final decision at WAIT.
- All results are research-only. The analyst never opens, modifies or closes broker or DEMO positions.
- Unit coverage added for plan direction, side-specific entry, quote freshness and higher-timeframe labeling. CI verification pending.


## 2026-11-26 fundamental-analysis context upgrade

- The authenticated Market Analyst now receives instrument-relevant upcoming high-impact macro events from the existing BiQuote calendar adapter, separately from the immediate blackout decision.
- Upcoming events are categorized into monetary policy, inflation, employment, growth/demand, business activity, bonds/yields, housing or other macro releases. Event currency, publisher/source, timestamp mode and high-impact classification are retained for audit/context.
- A scheduled event outside the configured immediate blackout window is displayed as upcoming context, not incorrectly treated as an active blackout. Date-only/tentative matching high-impact events continue to trigger the conservative same-UTC-day blackout.
- The calendar still cannot certify a CLEAR window because provider completeness is not independently verified. Missing, malformed, stale or incomplete data remains UNKNOWN.
- This is structured fundamental context, not a forecast or generative-AI conclusion. Further work remains: broader event horizon, reliable source redundancy/completeness, central-bank statement/yield context, and tested event-to-instrument relevance.

## 2026-11-26 market news context update

- The research analyst now optionally retrieves 24-hour headline context from the public GDELT DOC API for mapped FX, metals and crypto instruments. Results are timestamp-checked, deduplicated and shown with publisher domains.
- Headline labels use a small transparent keyword lexicon (positive/negative/mixed/unclassified). They are not a validated sentiment model, do not infer causal market impact and are not presented as a probability or trade direction.
- GDELT headline discovery is not an economic calendar. It cannot certify that no high-impact event is imminent. The analyst therefore continues to set the execution-quality news gate to UNKNOWN; no headline results never means CLEAR.
- Unsupported instruments and provider failures return an unavailable context without fabricated headlines. The research endpoint remains non-executing.
- A separate verified economic-calendar adapter, event importance/currency mapping, timezone validation, source redundancy and blackout-window tests remain outstanding. No generative-AI inference provider is connected yet. The corrected integration head passed Node workflow #1040 (591/591 tests) and full Traderwin workflow #1919 (serverless syntax, inline scripts, worker image build and isolated PostgreSQL migration checks).


### Instrument-scoped adverse headline checks

- The GDELT adverse-news tripwire now scopes queries to mapped instruments (including XAUUSD gold/USD, major FX pairs, silver and selected crypto assets). Results are cached independently per instrument.
- The continuous DEMO worker passes the active instrument into the same adapter; it no longer uses a single generic global headline cache for every market.
- Unsupported instruments remain UNKNOWN. This is deliberate: no broad or unrelated news search is treated as instrument-specific clearance.
- Provider headline timestamps are parsed and checked against the observation time before a headline can trigger BLACKOUT. Empty results, malformed timestamps, stale results and provider errors remain UNKNOWN.


## 2026-11-26 instrument-specific macro relevance update

- Upcoming calendar events now include a deterministic relevance score and HIGH/MEDIUM/LOW label based on event category and the selected instrument's currency exposure.
- USD monetary-policy, inflation and bond/yield releases are marked highly relevant to XAUUSD; employment and growth releases are also elevated. Other events use transparent category weights.
- Relevance is explicitly labelled as context only: it does not infer bullish/bearish direction, probability of profit or permission to trade. Existing blackout timing and UNKNOWN/fail-closed behaviour are unchanged.
- Regression tests cover gold sensitivity and lower-sensitivity housing context. This is still provider-limited calendar context, not a complete central-bank statement, bond-yield or geopolitical research feed.


## 2026-11-26 headline macro-topic context update

- GDELT contextual headlines now receive transparent keyword topic labels for monetary policy, bonds/yields, inflation, employment, geopolitical risk, growth/demand, energy and digital assets.
- Headlines also receive an instrument-aware HIGH/MEDIUM/LOW relevance score. XAUUSD rate/yield/inflation and geopolitical headlines are elevated; crypto-specific headlines are elevated for BTCUSD/ETHUSD.
- These are headline-keyword classifications only, not validated sentiment, causal impact or trade direction. They do not change the fail-closed news gate: GDELT cannot certify CLEAR and empty results remain UNKNOWN.
- Fixed an invalid backspace character in the negative-keyword boundary for the word "ban"; regression tests cover macro-topic classification and direction-neutral relevance.


## XAUUSD independent-reference gate correction (2026-11-26)

- The Market Analyst previously displayed the independent XAUS gold comparison but did not pass its status into the final market-intelligence gate. That meant the comparison was informational rather than an actual veto.
- The server-side analyst now requires the XAUS comparison to be `PASS` for XAUUSD before the market candidate can pass. A verified divergence returns `INDEPENDENT_REFERENCE_DIVERGENCE`; missing, stale or unverified reference data returns `INDEPENDENT_REFERENCE_NOT_VERIFIED`.
- The independent reference remains indicative and is never substituted for Deriv bid/ask. Other instruments do not require a gold reference.
- Regression tests cover PASS, BLOCK, UNKNOWN and non-gold behaviour. This is a research gate only; no execution is authorized.
