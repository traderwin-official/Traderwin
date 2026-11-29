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


## Deterministic WAIT explanations

The market-intelligence gate now returns a structured `waitExplanation` and the analyst endpoint exposes it as `decisionExplanation`. It classifies every blocking reason into distinct categories:

- `STALE_DATA`: stale, future-dated or invalidly timestamped quotes/evidence.
- `MISSING_EVIDENCE`: missing categories, too few independent providers, unverified or mismatched sources, unknown news clearance, or unavailable required inputs.
- `CONFLICTING_DIRECTION`: directional disagreement, weak agreement or independent-reference divergence.
- `ENTRY_NOT_CONFIRMED`: an unconfirmed trigger or unclosed candle.
- `RISK_OR_MARKET_BLOCK`: excessive spread, insufficient reward/risk, news blackout or unverified tradability.

Each reason includes a plain-language explanation and a concrete next action. A passing candidate is labelled `READY_FOR_RISK_REVIEW` / `ENTRY_CONFIRMED`, never as an executed trade or execution authorization. This explanation is deterministic and remains available when optional generative commentary is disabled or unavailable.

## Genuine entry-trigger confirmation

A matching higher-timeframe direction is not itself an entry trigger. The analyst now reports an entry as confirmed only when the server-generated strategy candidate contains either (a) a completed-candle breakout in the candidate direction beyond the prior 20-candle range, or (b) a matching directional structure break together with a same-direction liquidity sweep or rejection. If neither is present, `ENTRY_TRIGGER_NOT_CONFIRMED` remains a WAIT blocker. The response includes trigger type and reason; the result remains research-only and cannot authorize a broker order.


## Multi-timeframe coverage

- User-selected analysis timeframes remain M5, M15, H1 and H4.
- The analyst requests the next higher completed timeframe for confirmation: M5→M15, M15→H1, H1→H4 and H4→D1.
- D1 is an internal confirmation timeframe, not an additional user-selected trading timeframe.
- If the higher-timeframe candle feed is missing, stale, incomplete or directionally conflicting, the decision remains WAIT. A directional bias alone is not an entry trigger.
