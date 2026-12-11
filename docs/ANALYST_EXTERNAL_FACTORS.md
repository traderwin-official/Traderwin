# Young Tiger FX — external market factors

Status: core context adapters and consolidated Analyst presentation implemented; external provider licensing, credentials and live acceptance remain open. No new commercial provider is claimed connected. Runtime remains fail-closed until source permissions, verified coverage and live acceptance tests are complete.

## 1. Purpose

External factors add context to the technical XAUUSD analysis. They may raise risk, reduce confidence or force WAIT. They must never manufacture a BUY/SELL direction or override the deterministic market-intelligence gate.

## 2. XAUUSD factor model

| Factor | What to observe | Expected analytical use | Freshness / handling |
|---|---|---|---|
| Monetary policy | Fed/FOMC decisions, statements, minutes, speeches; other major central-bank surprises | Explain changes in expected policy rates and gold opportunity cost. Do not assume a rate decision has a one-way gold effect. | Event schedule checked before analysis; statements timestamped at publication; surprise and actual-vs-consensus separated. |
| US inflation | CPI, core CPI, PCE and core PCE, PPI, revisions | Compare actual with consensus and prior/revised values; assess implications for real rates and policy expectations. | Use official release timestamp and vintage; never compare values from different release vintages as if simultaneous. |
| US labour | Nonfarm payrolls, unemployment, wages, claims, JOLTS | Identify labour-market surprises and policy implications. | Event-time blackout; verify actual, consensus and previous/revision independently. |
| Rates and real yields | US Treasury nominal yields, TIPS real yields, yield curve, rate expectations | Measure the opportunity-cost channel and whether gold confirmation agrees with rates. | Require timestamp and instrument definition; stale daily observations are context only, not intraday triggers. |
| US dollar | Broad USD index or licensed major-pair basket | Identify dollar confirmation/divergence. | Use a licensed, timestamped series; do not substitute a single FX pair for a broad index without labeling it. |
| Geopolitical risk | Conflict escalation/de-escalation, sanctions, intervention, sovereign or banking stress | Raise uncertainty and identify possible safe-haven demand. | Multiple credible reports or official statements for material events; rumours remain unverified and cannot create a directional signal. |
| Gold positioning | CFTC COMEX gold futures COT positioning; ETF holdings/flows where licensed | Identify crowded positioning and weekly changes; use as slow context, not an intraday trigger. | COT is weekly, based on Tuesday positions and generally published Friday; always display report date and release date. |
| Energy and supply | Crude oil inventories, major supply disruptions, energy inflation | Secondary inflation/risk context only; avoid assuming direct gold causality. | EIA weekly series must be labeled by release period and publication time. |
| Market sentiment | Independently sourced headlines, analyst surveys or licensed sentiment measures | Context and disagreement detection, not standalone signal direction. | Keep source identity, article timestamp, publication domain, duplicate detection and confidence separate. |

## 3. Source hierarchy and licensing decisions

### Candidate A — official economic releases

- **Bureau of Labor Statistics (BLS):** official CPI and labour statistics API. Its API is publicly accessible. Cite retrieval date and include the BLS disclaimer that it cannot vouch for downstream analysis. Verify series IDs, release vintages and API limits. Do not imply BLS endorses Young Tiger FX.
- **BEA:** official GDP and PCE release tables/API. Verify the applicable API and data-use terms before redistribution.
- **Federal Reserve:** FOMC statements, minutes, calendars and official speeches are primary sources for policy announcements. Preserve publication timestamps and link the original release.
- **EIA:** free API registration provides official energy statistics, including weekly petroleum data. Use as secondary inflation/supply context only.
- **CFTC:** public COT reports provide weekly futures positioning. Tuesday positioning is generally released Friday; it is not real-time order flow and must not be represented as such.

### Candidate B — event schedule

- **Finance Calendar API:** its current Free Developer terms describe 100 successful schedule responses per UTC month, at most 10 per UTC day, covering UTC today through today+6. The free schedule response omits numerical fields; paid plans provide richer event values. Free access requires account/key approval. Attribution and each underlying publisher's terms still apply. Suitable for schedule discovery only after terms and completeness are reviewed; not an authoritative actual/consensus source by itself.
- **Trading Economics:** potential richer global calendar and macro context, but multi-user platform distribution requires an Enterprise/custom written agreement. Do not use a single-user plan for member-facing data.

### Candidate C — positioning and global context

- **CFTC COT:** preferred official weekly positioning source for COMEX gold. It is delayed by design; expose report date, release date and trader category. Never call it institutional live order flow.
- **ECB / IMF / World Bank:** suitable for slower international macro context after checking dataset-specific licenses, timestamps and redistribution conditions. Not intraday signals.
- **FRED:** do not connect its API to this AI Analyst under the currently published API terms. Those terms prohibit using FRED API content in connection with AI software, caching/archiving and several forms of redistribution. A series being visible through FRED does not override the original data owner's rights.

## 4. Event relevance for XAUUSD

Use relevance categories, not a hard-coded directional rule:

1. **Critical:** FOMC rate decision, Fed statement/press conference, US CPI/core CPI, PCE/core PCE, NFP/unemployment/wages, unexpected central-bank intervention or verified major geopolitical escalation.
2. **High:** Treasury/TIPS yield shocks, major Fed speeches, jobless claims, ISM/PMI surprises, major banking/sovereign stress.
3. **Medium:** GDP, retail sales, durable goods, EIA petroleum releases, major China demand/industrial data.
4. **Context only:** weekly COT, ETF flows, slower global macro series and broad sentiment surveys.

These levels determine research priority and protective handling, not whether gold should rise or fall. Direction must be inferred only from verified market reaction and independently confirmed price evidence.

## 5. Required event record

Every event must retain:

- Stable event ID and exact event name.
- Country, currency and instrument relevance.
- Original publisher/source and source URL.
- Scheduled timestamp in UTC, original timezone and whether the time is exact, tentative or date-only.
- Publication/retrieval timestamp and last-verified timestamp.
- Impact classification and the reason for that classification.
- Actual, consensus, previous and revised previous values as separate fields, with units and period.
- Original release timestamp, revision/vintage and attribution/licence metadata.
- Provider completeness watermark, coverage window and request status.
- Duplicate/cross-publisher relationship; do not count syndicated copies as independent sources.

Missing consensus is null, not zero. Missing actual is null, not a release miss. A date-only event must not be assigned an invented time.

## 6. Risk policy

- Any confirmed critical scheduled event blocks new entries within the configured pre/post window. Initial policy for review: 15 minutes before and 15 minutes after; FOMC, CPI, PCE and NFP should use a wider configurable window after measured slippage/spread testing. This is a conservative policy proposal, not a claim that a particular window is universally safe.
- An unscheduled high-impact event can set BLACKOUT only when the event is verified by an authoritative source or corroborated by independent credible publishers. A single ambiguous headline is a warning/UNKNOWN, not a directional trade instruction.
- BLACKOUT from any trusted existing risk adapter remains dominant. No external provider may turn BLACKOUT into CLEAR.
- CLEAR requires a complete, fresh, explicitly covered calendar/news window with a coverage watermark. An empty response, HTTP success, no headlines or missing event list is never CLEAR.
- Tentative/date-only event times remain conservatively blocked for the affected date when high impact and instrument-relevant; never fabricate an exact timestamp.
- On provider outage, stale data, conflicting actual values, missing attribution or unknown completeness, return UNKNOWN and WAIT.
- After release, require the market to form completed candles and re-check spread, volatility and price confirmation before considering any setup. Do not infer direction from the event surprise alone.

## 7. Independence and evidence rules

- Distinguish publisher from delivery vendor and underlying data origin. Three APIs that republish the same government release are one underlying fact, not three independent confirmations.
- Distinguish gold spot aggregates, futures prices, broker quotes, ETF prices and macro reference series. Never merge them into one price without instrument/contract, timestamp, currency and unit normalization.
- Never label retail tick volume as institutional order flow.
- Never count multiple intervals, endpoints, indicators or articles syndicated from one publisher as independent providers.
- Store raw source observations and normalized derived observations separately where the licence permits. Do not store or redistribute restricted source content.

## 8. Acceptance tests before production

1. Verify all configured source identities and upstream origins with vendor documentation or written confirmation.
2. Test BLS CPI and employment release records against the original official release pages, including revisions and retrieval timestamps.
3. Test a known FOMC event and a known NFP/CPI release across UTC and local time conversion; confirm exact/tentative handling.
4. Test duplicate syndicated headlines, contradictory reports, a false rumour, a confirmed emergency announcement and an empty provider response.
5. Simulate stale, future-dated, missing, malformed, rate-limited and unavailable provider responses; all must remain UNKNOWN/WAIT.
6. Verify blackout precedence across GDELT, BiQuote and the signed aggregator.
7. Test actual/consensus/previous/revised values with different units and missing fields; no null may become zero.
8. Verify event window boundaries, weekends, daylight-saving changes and UTC/local conversions.
9. Verify source attribution and commercial redistribution permission for every displayed or retained field.
10. Run a shadow-mode observation period with no orders. Compare event flags, timestamps and resulting spreads/slippage against actual market behaviour before tuning windows.

## 9. Current implementation boundary

Already wired in the Analyst: GDELT headline discovery, GDELT adverse-headline tripwire, BiQuote high-impact calendar risk, XAUUSD reference comparison, the optional signed evidence aggregator, and an official Federal Reserve FOMC date-range schedule cross-check. The FOMC schedule is tentative/date-only context; it creates a conservative BLACKOUT on either active meeting date in U.S. Eastern time, but never invents a decision time or certifies calendar CLEAR. GDELT headline labels are keyword context only; neither empty GDELT results nor an empty BiQuote calendar response certifies CLEAR.

Wired in research-only mode: an optional official BLS API v2 adapter retrieves five fixed monthly CPI/core CPI, unemployment, nonfarm payroll and wage series when `MARKET_ANALYST_BLS_API_KEY` is configured. An optional BEA adapter retrieves monthly NIPA Table T20807 PCE and PCE-ex-food-and-energy monthly price-change observations when `MARKET_ANALYST_BEA_API_KEY` is configured. An optional CFTC adapter retrieves the latest two weekly COMEX Gold futures-only disaggregated positioning reports from the public CFTC API; it uses contract code `088691`, rejects stale/future records, and labels all data as delayed context only. The CFTC adapter needs no API key. An official U.S. Treasury XML adapter joins daily nominal `BC_10YEAR` and TIPS real `TC_10YEAR` yields by matching observation date; it requests only the current month, rejects future/stale observations, and remains end-of-day context rather than live pricing. BLS and BEA observations are displayed with their monthly observation periods and source attribution; they are explicitly classified CONTEXT_ONLY, never used as intraday triggers or event-calendar clearance, and future-dated observations are rejected. Without each key its adapter reports UNAVAILABLE. These are not live release-alert feeds.

Consolidated into the research summary: official BLS/BEA monthly observations, Treasury nominal/real yield movement, CFTC weekly positioning and headline topic counts are now presented together by `lib/analyst-macro-context.js`. The output is explicitly CONTEXT_ONLY, exposes unavailable factors, never computes a gold directional bias, never clears the event gate, and never authorizes execution. Automated unit and summary-integration tests cover available and missing data.

Still not connected or production-verifiable: BLS release-calendar/actual-versus-consensus event adapter, BEA publication-time/actual-versus-consensus release adapter, Federal Reserve release-time/actual policy-decision adapter, a licensed event calendar with complete coverage, broad USD index, ETF flows, a verified geopolitical-event corroboration layer, and the external signed aggregator service. These require confirmed public-source semantics or commercial credentials/licensing; they cannot be truthfully completed by inventing provider identities, buying subscriptions, or inserting dummy credentials.

Do not set provider credentials, buy subscriptions, weaken the three-source rule, merge PRs or enable production execution as part of this documentation work. The Analyst remains fail-closed until operational evidence and explicit release approval are available.

## Official references

- BLS API and developer guide: https://www.bls.gov/audience/developers.htm
- BLS API terms: https://www.bls.gov/developers/termsOfService.htm
- EIA API technical documentation: https://www.eia.gov/opendata/documentation.php
- EIA API overview: https://www.eia.gov/developer/
- U.S. Treasury daily interest-rate XML feed: https://home.treasury.gov/treasury-daily-interest-rate-xml-feed
- U.S. Treasury interest-rate statistics and yield methodology: https://home.treasury.gov/policy-issues/financing-the-government/interest-rate-statistics
- Federal Reserve FOMC meeting calendar: https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm
- BEA PCE price index and release tables: https://www.bea.gov/data/personal-consumption-expenditures-price-index/ (monthly PCE inflation table 2.8.7; API table ID T20807).
- BEA NIPA table numbering guide: https://www.bea.gov/help/faq/125
- CFTC Commitments of Traders: https://www.cftc.gov/MarketReports/CommitmentsofTraders/index.htm
- CFTC Disaggregated Futures-Only COMEX Gold dataset: https://publicreporting.cftc.gov/Commitments-of-Traders/Disaggregated-Futures-Only/72hh-3qpy
- CFTC Public Reporting API guide: https://publicreporting.cftc.gov/stories/s/COT-Help/p2fg-u73y/
- Finance Calendar API terms: https://www.financecalendar.com/api/terms/
- FRED API terms and restrictions: https://fred.stlouisfed.org/legal/
- IMF Data APIs: https://data.imf.org/en/Resource-Pages/IMF-API