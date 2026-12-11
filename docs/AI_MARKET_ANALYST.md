# AI market analyst commentary

The market analyst now has an optional Vercel AI Gateway commentary layer. It explains the existing deterministic research output; it does not calculate or authorize trades.

## Safety contract

- The deterministic market-intelligence gate remains the only authority for WAIT/BUY/SELL, confidence, and gate reasons.
- If the gate says WAIT, the AI prompt explicitly requires WAIT and forbids a BUY/SELL suggestion.
- AI output is plain-text commentary only. It cannot change entry, stop-loss, take-profit, risk, account mode, broker permissions, or execution authorization.
- AI provider errors, timeouts, empty output, and invalid model configuration return an UNAVAILABLE status. The underlying market analysis still succeeds.
- Provider-generated text is displayed as untrusted text via textContent, not interpreted as HTML.
- The feature is disabled by default to avoid enabling billable model calls without an explicit operator decision.

## Vercel configuration

When the operator is ready to enable it, set these non-secret environment variables in the Vercel project:

- `AI_MARKET_ANALYST_ENABLED=true`
- `AI_GATEWAY_MODEL=alibaba/qwen3.7-flash` (or another exact model ID from the live AI Gateway catalogue)

Vercel deployments can authenticate to AI Gateway with the deployment's Vercel OIDC token. Do not paste API keys into source code or chat. An explicit AI Gateway budget and a controlled live smoke test should be completed before enabling this flag for all members.

The selected default model was checked against the live AI Gateway catalogue: Qwen 3.7 Flash supports text output, structured-output capability, and its listed provider endpoint advertises zero-data-retention and no-training. Pricing and provider availability can change; re-check the live catalogue before changing the model.

## Response contract

The market analyst response includes `aiAnalysis`:

- `DISABLED`: feature flag is off; deterministic research is still returned.
- `READY`: an explanatory narrative was generated, with model and token usage metadata.
- `UNAVAILABLE`: the AI layer could not generate commentary; deterministic research remains authoritative.

No AI response ever sets `executionAuthorized` to true.


## Independent evidence integration

The authenticated Market Analyst now has an optional server-side signed evidence aggregator. It receives only the requested instrument, timeframe and request timestamp; the Deriv candidate direction is deliberately not sent to the provider.

Configure these server-only environment variables on the API deployment:

- `MARKET_ANALYST_INDEPENDENT_EVIDENCE_URL` — HTTPS POST endpoint for the evidence aggregator.
- `MARKET_ANALYST_INDEPENDENT_EVIDENCE_API_TOKEN` — bearer token for that endpoint.
- `MARKET_ANALYST_INDEPENDENT_EVIDENCE_HMAC_SECRET` — HMAC-SHA256 secret of at least 32 characters.
- `MARKET_ANALYST_INDEPENDENT_EVIDENCE_SOURCES` — comma-separated exact provider identities; at least three distinct names.

The endpoint must return JSON containing `signedPayload` (the exact serialized UTF-8 payload string) and `signature` (lowercase hexadecimal HMAC-SHA256 of that exact string). The payload schema is `YT_ANALYST_EVIDENCE_V1`, with `completeness: COMPLETE`, matching instrument/timeframe, a checkedAt timestamp no more than 60 seconds old, at least three distinct allowlisted provider observations, and complete signed news and calendar clearance. Each evidence observation must be no more than five minutes old. Chart evidence must match the requested timeframe; multi-timeframe evidence must include the requested frame and a higher frame.

A signed CLEAR is accepted only when its source list is non-empty, allowlisted, unique and its completeness is COMPLETE. Built-in GDELT or BiQuote BLACKOUT always wins over signed CLEAR. Missing, partial, stale, mismatched, duplicate, unallowlisted or incorrectly signed responses return UNAVAILABLE and preserve WAIT. The dashboard's research summary exposes provider count and source status. The Analyst screen also presents a dedicated external-factor and source-audit panel so users can inspect each feed status and the latest macro context.

This is an integration contract, not proof that a provider service or credentials have been provisioned. Until the operator supplies a real aggregator URL, token, HMAC secret and three genuine independent provider identities, the analyst remains fail-closed. Never use placeholder sources or fabricated provider responses. The evidence bundle can improve research readiness only; it never authorizes an order.


## External macro, news and positioning factors

See [`ANALYST_EXTERNAL_FACTORS.md`](./ANALYST_EXTERNAL_FACTORS.md) for the XAUUSD external-factor framework, official source candidates, licensing restrictions, event-risk policy, source-independence rules and production acceptance tests. The framework distinguishes event schedules from official published values, macro context from intraday triggers, and weekly COT positioning from live order flow. It does not claim these additional sources are connected; current GDELT/BiQuote behavior and fail-closed WAIT rules remain unchanged until each new adapter is implemented and verified.


## Completed-candle structure intelligence (Tiger AI Analyst V3)

The Analyst also computes a deterministic structure report for M5, M15, H1 and H4 using completed OHLC candles. It reports confirmed swing highs/lows, broad structural direction, close-confirmed BOS/CHOCH labels, a protected swing level, wick-and-reclaim sweep proxies, and the latest recent three-candle fair-value gap with mitigation status.

The selected timeframe and its next-higher timeframe remain part of the existing required analysis path. Other structure timeframes are optional context; an unavailable frame is labeled UNAVAILABLE and is never silently inferred. This structure layer is descriptive only: it does not add a directional vote or bypass the existing market-intelligence gate.

Interpretation limits: confirmed pivots lag by two right-hand candles; BOS/CHOCH labels are mechanical price-structure descriptions; wick sweeps do not reveal actual resting orders; and FVGs are not guaranteed to fill. The analysis does not provide exchange-wide depth, institutional order flow or broker order-book data. See [Tiger AI Analyst V3 structure notes](./TIGER_AI_ANALYST_V3_STRUCTURE.md).
