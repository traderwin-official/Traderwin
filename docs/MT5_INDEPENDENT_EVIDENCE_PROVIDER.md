# MT5 independent-evidence provider contract

The website MT5 DEMO scalper and Tiger Scheme standalone EA use the same server-side `evaluateMt5MarketRiskGate` evaluator. The terminal's own candles and signal count as one source only. The gate requires at least three genuinely independent, allowlisted provider sources in addition to the terminal evidence.

## Server environment

Configure these server-only environment variables on the API deployment:

- `MT5_INDEPENDENT_EVIDENCE_URL` — HTTPS POST endpoint for the independent-evidence aggregator
- `MT5_INDEPENDENT_EVIDENCE_API_TOKEN` — bearer token sent to that endpoint
- `MT5_INDEPENDENT_EVIDENCE_HMAC_SECRET` — shared signing secret, at least 32 characters
- `MT5_INDEPENDENT_EVIDENCE_SOURCES` — comma-separated exact source names allowed to attest evidence; configure at least three distinct providers

Do not put these secrets in the browser, website bundle, MQL5 inputs, or Git repository. Do not reuse the MT5 bridge token or standalone license key.

## Request

The server sends a JSON POST similar to:

```json
{
  "schema": "YT_INDEPENDENT_EVIDENCE_REQUEST_V1",
  "instrument": "XAUUSD",
  "timeframe": "M5",
  "requestedAt": "2026-12-06T12:00:00.000Z"
}
```

The request intentionally does not include the terminal's BUY/SELL candidate. Independent providers must assess their own evidence without being steered toward the terminal's direction.

## Signed response

The endpoint returns `application/json` containing `signedPayload` and `signature`. The signature is lowercase hexadecimal HMAC-SHA256 over the exact UTF-8 `signedPayload` string, using the configured HMAC secret.

The signed payload JSON must have this shape:

```json
{
  "schema": "YT_INDEPENDENT_EVIDENCE_V1",
  "completeness": "COMPLETE",
  "instrument": "XAUUSD",
  "checkedAt": "2026-12-06T12:00:00.000Z",
  "evidence": [
    {
      "source": "PROVIDER_ALPHA",
      "category": "sentiment",
      "direction": "NEUTRAL",
      "confidence": 80,
      "asOf": "2026-12-06T11:59:30.000Z",
      "detail": "Brief source-specific evidence summary"
    },
    {
      "source": "PROVIDER_BRAVO",
      "category": "news",
      "direction": "BUY",
      "confidence": 78,
      "asOf": "2026-12-06T11:59:40.000Z",
      "detail": "Brief source-specific evidence summary"
    },
    {
      "source": "PROVIDER_CHARLIE",
      "category": "fundamental",
      "direction": "NEUTRAL",
      "confidence": 75,
      "asOf": "2026-12-06T11:59:45.000Z",
      "detail": "Brief source-specific evidence summary"
    }
  ],
  "newsRisk": {
    "status": "CLEAR",
    "completeness": "COMPLETE",
    "checkedAt": "2026-12-06T12:00:00.000Z",
    "sources": ["PROVIDER_ALPHA"]
  },
  "calendarRisk": {
    "status": "CLEAR",
    "completeness": "COMPLETE",
    "checkedAt": "2026-12-06T12:00:00.000Z",
    "sources": ["PROVIDER_BRAVO"]
  }
}
```

Requirements:
- Top-level `completeness` must be exactly `COMPLETE`; partial or unknown coverage is rejected.
- `newsRisk` and `calendarRisk` must each include `status`, `completeness`, `checkedAt` and non-empty allowlisted `sources`. A signed `CLEAR` is accepted only with `completeness: COMPLETE` and a timestamp no more than 60 seconds old. `BLACKOUT` always blocks; `UNKNOWN` never clears a built-in unknown.
- `instrument` must match the canonical requested instrument.
- `checkedAt` must be no more than 60 seconds old and cannot be future-dated.
- At least three evidence items from three different allowlisted sources are required. A source may appear only once in the envelope.
- `source` must exactly match one configured source name and must never be `MT5_TERMINAL`.
- `category` must be one of: technical, multi_timeframe, price_action, liquidity, order_flow, sentiment, news, volatility, fundamental.
- `direction` must be BUY, SELL, or NEUTRAL. NEUTRAL is valid context and does not add directional votes.
- `confidence` must be 0–100. `asOf` must be fresh (at most five minutes old) and not future-dated.
- Chart evidence categories must carry `timeframe: M5`; multi_timeframe evidence must carry `timeframes` with M5 and at least one higher timeframe.
- The server validates the HMAC in constant time and mints its own evidence attestations. A client-supplied `adapterVerified` flag is never trusted.

## Fail-closed behavior

Missing credentials, provider timeout, non-HTTPS endpoint, bad signature, incomplete coverage, stale timestamps, duplicate/unapproved sources, or malformed evidence returns no independent evidence. The shared market-intelligence gate then returns WAIT/NO_TRADE. It does not authorize broker execution.

The GDELT headline adapter remains context-only and the BiQuote calendar adapter remains UNKNOWN when its coverage is incomplete. A signed complete feed may replace UNKNOWN for news/calendar only; it can never override a built-in BLACKOUT. XAUUSD still requires the separate XAUS reference-price check.
