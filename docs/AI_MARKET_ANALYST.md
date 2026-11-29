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
