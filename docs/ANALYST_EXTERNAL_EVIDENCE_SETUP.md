# Young Tiger FX — Smart Analyst external evidence provider

Status: integration contract and operator checklist. This document does not mark any provider as connected or verified.

The Smart Analyst accepts independent directional evidence and news/calendar clearance only from the signed server-side adapter configured below. Missing, stale, incomplete, mismatched or invalidly signed responses remain `UNKNOWN` and block a directional market decision. Do not replace missing evidence with estimates, browser values, scraped headlines, or fabricated provider records.

## Required server environment

Configure these values in the Vercel project that serves the Analyst API (Preview first):

- `MARKET_ANALYST_INDEPENDENT_EVIDENCE_URL`: HTTPS endpoint for the trusted evidence aggregator. No credentials, fragments or non-HTTPS URLs.
- `MARKET_ANALYST_INDEPENDENT_EVIDENCE_API_TOKEN`: bearer token used by the Analyst when requesting the endpoint.
- `MARKET_ANALYST_INDEPENDENT_EVIDENCE_HMAC_SECRET`: shared HMAC-SHA256 secret, at least 32 characters.
- `MARKET_ANALYST_INDEPENDENT_EVIDENCE_SOURCES`: comma-separated allowlist of at least three unique provider identifiers. Identifiers are case-sensitive and must match the signed payload exactly.
- `MARKET_ANALYST_MAX_SPREAD_BPS`: positive numeric maximum spread in basis points. If absent or invalid, the quality gate blocks.

Keep secrets server-side. Never place them in `index.html`, browser storage, public environment variables, Git commits, chat messages, or MT5 terminal inputs. Use separate Preview and Production credentials. Do not configure Production as part of this checklist.

## Request contract

The Analyst sends a POST request with a bearer token and JSON body:

```json
{
  "schema": "YT_ANALYST_EVIDENCE_REQUEST_V1",
  "instrument": "XAUUSD",
  "timeframe": "M15",
  "requestedAt": "2026-12-11T12:00:00.000Z"
}
```

The endpoint must return JSON with `signedPayload` (a JSON string) and `signature` (64 lowercase or uppercase hexadecimal characters). The signature is HMAC-SHA256 of the exact UTF-8 bytes of `signedPayload`, using the shared HMAC secret. Do not parse and reserialize the payload before signing it.

## Signed payload contract

The decoded payload must use schema `YT_ANALYST_EVIDENCE_V1`, match the requested instrument and timeframe, declare `completeness: "COMPLETE"`, and have a `checkedAt` timestamp no more than 60 seconds old.

Example shape (illustrative only; the provider must supply genuinely observed, timestamped evidence):

```json
{
  "schema": "YT_ANALYST_EVIDENCE_V1",
  "instrument": "XAUUSD",
  "timeframe": "M15",
  "completeness": "COMPLETE",
  "checkedAt": "2026-12-11T12:00:00.000Z",
  "evidence": [
    {
      "category": "multi_timeframe",
      "direction": "SELL",
      "source": "provider-a",
      "confidence": 88,
      "asOf": "2026-12-11T11:59:40.000Z",
      "timeframes": ["M15", "H1"],
      "detail": "Observed M15/H1 alignment"
    },
    {
      "category": "price_action",
      "direction": "SELL",
      "source": "provider-b",
      "confidence": 84,
      "asOf": "2026-12-11T11:59:45.000Z",
      "timeframe": "M15",
      "detail": "Observed confirmed close below prior swing"
    },
    {
      "category": "liquidity",
      "direction": "SELL",
      "source": "provider-c",
      "confidence": 82,
      "asOf": "2026-12-11T11:59:50.000Z",
      "timeframe": "M15",
      "detail": "Observed sweep and reclaim"
    }
  ],
  "newsRisk": {
    "status": "CLEAR",
    "completeness": "COMPLETE",
    "checkedAt": "2026-12-11T12:00:00.000Z",
    "sources": ["provider-a", "provider-b", "provider-c"]
  },
  "calendarRisk": {
    "status": "CLEAR",
    "completeness": "COMPLETE",
    "checkedAt": "2026-12-11T12:00:00.000Z",
    "sources": ["provider-a", "provider-b", "provider-c"]
  }
}
```

The example is a schema illustration, not a suggested signal or a claim that those providers are connected. A real response must reflect independently collected evidence. The same provider may not be repeated as multiple evidence rows; evidence sources must be allowlisted, unique and distinct from `DERIV` and `MT5_TERMINAL`.

## Validation rules enforced by the Analyst

- At least three evidence rows and three unique allowlisted sources.
- Evidence categories and directions must be recognized; confidence must be numeric from 0 to 100.
- Evidence timestamps must not be in the future or older than five minutes.
- Chart evidence must match the requested timeframe. Multi-timeframe evidence must include the requested timeframe and at least one higher timeframe.
- The signed envelope must be complete, match instrument/timeframe, and be no older than 60 seconds.
- News and calendar clearance must each have a recent timestamp and unique allowlisted sources. A `CLEAR` status additionally requires `completeness: "COMPLETE"`.
- Market gate also independently checks candle freshness, live quote freshness, approved instrument, spread, risk/reward, entry trigger, and—on XAUUSD—the independent gold reference.
- The final Analyst output is research-only. Even a BUY/SELL decision does not authorize a paper or broker order.

## Preview acceptance checklist

1. Configure the five environment values in Vercel Preview only.
2. Confirm the endpoint returns a valid signed envelope for XAUUSD M15 and that its source timestamps are real.
3. Run Smart Analyst and inspect `independentEvidence.status`, `marketIntelligence.decision`, all gate reasons, calendar/news statuses and the final decision.
4. Test invalid signature, stale timestamp, incomplete calendar, missing spread and source mismatch. Each must produce WAIT.
5. Repeat for M5, M15, H1 and H4 as supported by the endpoint.
6. Keep Production, REAL trading and MT5 order submission disabled until separately reviewed and explicitly authorized.

If the endpoint or any clearance cannot be verified, leave the environment unset and accept WAIT. Do not weaken the gate to force a directional answer.
