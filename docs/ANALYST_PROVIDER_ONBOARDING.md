# Young Tiger FX — Independent Analyst Provider Onboarding

## Purpose

This document records the provider-selection and licensing gate for the signed evidence adapter introduced in PR #89. The website Analyst must remain useful in limited mode while this work is completed. No provider is treated as connected until its real credentials, coverage, permitted use, and live responses have been verified.

## Current state

The application-side adapter is implemented in `lib/analyst-independent-evidence.js`. It expects one HTTPS aggregator endpoint, a bearer token, an HMAC secret, and an exact allowlist of at least three provider identities. The endpoint must return the documented `YT_ANALYST_EVIDENCE_V1` signed payload.

No real aggregator endpoint, provider credentials, or three verified provider identities are currently provisioned. Do not populate these settings with dummy values. Until the provider service exists, the adapter correctly reports UNAVAILABLE and the Analyst must not claim independent verification.

## Provider licensing findings (checked 9 December 2026)

| Provider | Useful capabilities | Published plan / restriction | Decision |
|---|---|---|---|
| Twelve Data | Forex rates/history; broader commodity market data on higher plans | Basic is free but is licensed for personal/internal use, not data displayed to customers or the public. Commodity market data is not included in Basic. Business pricing is separate. | Do not use Basic in the public platform. Request a business quote and written XAUUSD + intraday + display/derived-use rights before selection. |
| Finnhub | Forex feeds from multiple brokers, forex news, technical analysis; enterprise offering | Listed forex Basic/Standard plans are personal-use. Finnhub separately advertises startup/enterprise commercial licensing with redistribution rights by quote. | Strong candidate for a commercial quote, but do not use a personal plan. Confirm gold symbol coverage, M5/M15/H1/H4 candles, source attribution, derived evidence and redistribution rights in writing. |
| Trading Economics | Global economic calendar with actual/previous/consensus, macro indicators, news, commodity quotes, live streaming; documented intraday market bars | Standard: $49 trial week then $199/month, 500 REST requests/month and single-user. Professional: $99 trial week then $399/month, 5,000 requests/month and paid seats. Enterprise is custom-priced and explicitly lists white-label and client/partner redistribution rights. | Strong calendar/macro candidate; gold and intraday capability are technically promising. Public multi-user use requires Enterprise/custom written licensing. Not yet approved as an independent multi-feed authority. |
| Alpha Vantage | FX and other financial data endpoints | Terms grant personal, non-commercial use unless otherwise agreed; commercial use requires contacting sales. | Not a free commercial shortcut. Request written commercial terms and confirm XAUUSD/intraday coverage before considering. |
| GDELT | Broad global news monitoring | Existing project integration; not a market-price feed or an independent economic-calendar replacement. | Retain as a news signal, with its current completeness limitations. |

Official references:
- Twelve Data pricing and licence distinctions: https://twelvedata.com/pricing
- Finnhub forex pricing: https://api.finnhub.io/pricing-forex-api
- Finnhub startup/enterprise commercial offering: https://finnhub.io/pricing-startups-and-enterprise
- Finnhub API documentation: https://finnhub.io/docs/api
- Trading Economics API pricing: https://tradingeconomics.com/api/pricing.aspx?category=index
- Trading Economics API distribution/pricing explanation: https://tradingeconomics.com/analytics/api.aspx?source=api
- Alpha Vantage terms: https://www.alphavantage.co/terms_of_service/
- Alpha Vantage commercial data policy: https://www.alphavantage.co/realtime_data_policy/


## Provider 1 qualification — Finnhub (reviewed 9 December 2026)

**Decision: CONDITIONAL CANDIDATE — not connected and not approved for production use.**

What the public API documentation confirms:

- Finnhub advertises direct connections to more than ten forex brokers. Its documented forex-exchange endpoint includes examples such as OANDA, FXCM, Forex.com, IC Markets and FxPro. The actual exchange list and symbol list must be retrieved with an entitled account; examples are not proof that every instrument is available from every broker.
- Forex symbols are discovered through the forex-symbol endpoint for a selected exchange. The provider's own returned symbol identifier must be used; the platform must not assume that the Deriv symbol `frxXAUUSD` maps to a Finnhub symbol.
- Forex OHLC candles are marked Premium in the API documentation. Supported resolutions are 1, 5, 15, 30, 60 minutes, daily, weekly and monthly, subject to instrument/exchange availability. This potentially covers M5/M15/H1 but does not prove XAUUSD coverage.
- Forex market news is documented. The economic-calendar endpoint is marked Premium.
- API authentication supports the `X-Finnhub-Token` request header. Keep this token server-side; do not put it in a browser URL or client bundle.

What remains unverified:

1. Whether Finnhub currently exposes XAUUSD (gold spot) for one or more broker exchanges under the proposed commercial entitlement.
2. Whether the chosen commercial agreement permits the platform to consume, transform and show derived analysis to multiple Young Tiger FX members.
3. Which upstream broker/feed identities are actually attached to each returned observation, and whether they are genuinely independent.
4. Commercial price, request limits, latency/service-level commitments, historical depth, attribution and caching terms.
5. Whether the commercial entitlement includes forex candles, forex news and economic calendar together or requires separate data packs.

### Finnhub qualification checklist

Do not request a personal-use API key for production. The next Finnhub-specific step is a written commercial/enterprise enquiry. Ask Finnhub to confirm in writing:

- Commercial use by a multi-user forex analysis website.
- Permission to display derived signals, confidence, support/resistance and other analytical outputs to authenticated members; clarify whether raw quotes/candles may be displayed or stored.
- XAUUSD spot coverage and exact symbol identifiers for each available broker/exchange.
- Availability and entitlement for M5, M15, H1 and H4 candles, plus live quote/trade updates.
- Forex news and economic-calendar entitlements, timestamps, event impact/importance fields and coverage windows.
- The upstream source identity attached to each observation and whether the feeds represent distinct independent broker prices.
- Price, billing term, API request limits, rate limits, latency, SLA, attribution, caching and retention rules.
- Whether Finnhub permits the signed evidence aggregator to process the data and return only derived evidence/status to the website.

**Technical integration rule:** if approved, implement Finnhub as one provider connector behind the server-side aggregator. Discover and verify the broker symbol list at runtime, map XAUUSD only from a confirmed provider response, normalize candle timestamps/intervals, and record the actual upstream broker identity. A Finnhub response is one provider observation; it must never be counted as several independent sources merely because Finnhub offers several exchange connections. If gold coverage or licence rights cannot be confirmed, disable this connector and move to the next provider candidate without affecting the existing Analyst.

Official technical references:
- Finnhub API overview: https://api.finnhub.io/
- Finnhub API documentation (forex exchanges, forex symbols, premium forex candles, forex news and premium economic calendar): https://finnhub.io/docs/api
- Finnhub commercial/startup offering: https://finnhub.io/pricing-startups-and-enterprise
- Finnhub forex pricing: https://api.finnhub.io/pricing-forex-api



## Provider 2 qualification — Trading Economics (reviewed 9 December 2026)

**Decision: QUALIFIED FOR CALENDAR/MACRO EVALUATION — not connected and not approved for production.**

What official documentation confirms:

- The API provides economic indicators, market quotes, news, an economic calendar, and streaming updates. Calendar records include actual, previous and consensus values for many events.
- The documented market API includes a gold commodity quote example with symbol `XAUUSD:CUR`. Treat this as Trading Economics' commodity-market symbol, not as proof that it is identical to a broker's executable XAUUSD spot feed.
- The current API documentation exposes intraday OHLC endpoints with `1m`, `5m`, `10m`, `15m`, `30m`, `1h`, `2h`, and `4h` intervals. This technically aligns with the Analyst's M5/M15/H1/H4 needs. Intraday history is documented as limited to the most recent 30 days.
- The API supports server-side authentication using an Authorization header. Keep credentials on the server; never expose them in browser code or client-visible URLs.
- Trading Economics states that financial-market data is aggregated from diverse third-party providers. Its API docs do not, by themselves, establish the exact upstream source identity for every gold observation.

Commercial and operational restrictions:

- The published Standard plan is $49 for a trial week, then $199 monthly; it lists 500 REST requests/month and is explicitly single-user.
- Professional is $99 for a trial week, then $399 monthly; it lists 5,000 REST requests/month and paid user seats.
- Enterprise is custom-priced and explicitly lists white-label use and redistribution of data to clients and partners under enterprise licensing. This is the only published plan description that clearly matches a multi-user public platform distribution model.
- Trial fees are non-refundable. The pricing page says trial subscriptions automatically charge after the trial unless cancelled. No trial has been started.
- The API terms describe a limited personal, non-transferable licence. Do not infer public redistribution rights from ordinary API access or a Professional seat-based plan.

What remains unverified:

1. Whether Enterprise licensing explicitly permits Young Tiger FX's intended public website, member access, caching, derived indicators/signals, retention and audit records.
2. The precise upstream origin, timestamp semantics, update cadence, latency and data-quality guarantees for `XAUUSD:CUR`.
3. Whether the gold commodity quote and intraday endpoint return consistent, sufficiently fresh OHLC bars for all required intervals in the intended entitlement.
4. Whether the same gold series is appropriate for technical analysis, rather than only macro/reference context; compare it against the existing Deriv feed and other genuinely independent broker feeds.
5. API request quotas, streaming connection limits, rate limits, historical depth, attribution, SLA, outage handling and all extra costs under the proposed Enterprise contract.
6. Whether news/calendar fields provide the event impact, forecast, actual, revision, country, timestamp/timezone and coverage needed for a defensible event-risk gate.

### Trading Economics qualification checklist

Before selecting this provider, obtain written Enterprise terms confirming:

- Multi-user access and redistribution/display to Young Tiger FX members.
- Whether raw quotes and OHLC bars may be displayed, stored, cached or only transformed into derived analysis.
- Permission to display derived market-analysis outputs, confidence and event-risk assessments.
- Exact `XAUUSD:CUR` definition, market session, quote source, timestamp/update cadence, latency and whether the quote is spot, futures-derived or another commodity reference series.
- Availability and quality of M5, M15, H1 and H4 gold bars; confirm the 30-day intraday history limit and any longer-history product.
- Calendar coverage, impact classifications, actual/previous/consensus/revisions, event timestamps and streaming behaviour.
- Upstream source identity and whether the gold observations are independent from other feeds being considered.
- API request limits, streaming limits, pricing, SLA, attribution, caching, retention, and cancellation terms.

**Integration rule:** if commercially approved, use Trading Economics primarily for economic-calendar and macro context. Its gold quote/candles may be used as one supplementary market observation only after symbol semantics, latency, bar quality and upstream provenance are verified. Never count multiple Trading Economics instruments or endpoints as multiple independent sources. Never treat an empty calendar response as proof of CLEAR unless completeness for the relevant window is established. Preserve the current WAIT/BLACKOUT rules and keep execution authorization disabled.

Official technical and licensing references:
- API getting started and authentication: https://docs.tradingeconomics.com/get_started/
- API endpoint catalogue: https://api.tradingeconomics.com/swagger/index.html
- Markets and intraday documentation: https://docs.tradingeconomics.com/markets/
- Market-data aggregation caveat: https://docs.tradingeconomics.com/markets/snapshot/
- Developer API overview: https://developer.tradingeconomics.com/
- API pricing and plan restrictions: https://tradingeconomics.com/api/pricing.aspx
- Terms and personal/non-transferable licence: https://tradingeconomics.com/terms.aspx

## Recommended procurement approach

1. Keep the current Deriv market feed and existing GDELT/BiQuote risk checks. They remain separate from the new independent evidence service.
2. Request a commercial quote from Finnhub for forex/metal market data and permitted use in a multi-user platform. Ask specifically whether XAUUSD is available, which underlying broker feeds are distinct, supported candle intervals, latency, historical depth, attribution requirements, caching, and whether derived analytical signals may be shown to members.
3. Request a quote from Trading Economics for a multi-user public website/API integration covering the economic calendar and gold/commodity data. Confirm the license permits the exact display and derived-use model.
4. Ask Twelve Data for a business plan quote as an alternate market-data provider, specifically confirming XAU/USD (or the supported gold symbol), intraday intervals, and public customer-facing display rights.
5. Select at least three genuinely distinct data origins only after examining the upstream source behind each feed. Three API brands that repackage the same underlying broker/exchange feed do not count as three independent sources.
6. Keep the number of paid subscriptions at zero until the operator explicitly approves a written quote. Do not start trials that auto-renew or incur fees without approval.

## What the provider service must do

The aggregator should be a server-side Vercel function or another explicitly approved server-side service. It must:

- Accept only instrument, timeframe and request timestamp; never receive the candidate direction.
- Query only providers whose terms permit this platform's use.
- Normalize timestamps, symbol names, bid/ask or OHLC values, source identity and timeframe.
- Preserve the actual upstream source identity; never relabel a broker feed as an independent vendor.
- Reject missing, delayed, stale, malformed, duplicated or mismatched observations.
- Require evidence for the requested timeframe and at least one higher timeframe where applicable.
- Return a complete news and calendar status only when the source coverage is demonstrably complete for the requested window. An empty response is not proof of CLEAR.
- Sign the exact serialized payload with HMAC-SHA256 and return the signature to the website adapter.
- Keep API keys and the HMAC secret server-side only. Never expose them to browser code, logs, analytics, or user-visible responses.
- Rate-limit and cache provider requests within each provider's licence and freshness constraints; do not use caching to disguise stale data.
- Report source-level status, timestamp, coverage, and failure reason for auditability.

## Full-mode acceptance tests

Full mode is not enabled merely because environment variables exist. It requires all of the following:

- At least three distinct, allowlisted upstream data origins with documented rights for Young Tiger FX's intended use.
- Real XAUUSD and selected forex-pair coverage, including the required M5/M15/H1/H4 intervals.
- Fresh, correctly mapped observations with source timestamps and no duplicate upstream origin.
- Valid HMAC signature and exact instrument/timeframe matching.
- News and economic-calendar coverage verified for the relevant risk window.
- Tests for stale feeds, provider outage, rate limiting, conflicting directions, incomplete calendars, invalid signatures, and symbol mapping errors.
- A controlled live-data smoke test with execution disabled.
- An explicit operator decision before any paid plan or production enablement.

Until every acceptance condition passes, show the Analyst's limited-evidence status clearly and retain WAIT whenever the existing market-intelligence gate requires it. Independent evidence never authorizes an order; `executionAuthorized` remains false.
