# Young Tiger FX AI Analyst: WAIT diagnostics

The authenticated market analyst remains research-only. Its deterministic market-intelligence gate is the sole authority for BUY, SELL or WAIT. Optional AI commentary may explain the supplied evidence, but it cannot change the gate or authorize execution.

## Structured diagnostics

The analyst response now includes `waitDiagnostics` at the top level and inside `researchSummary`. It reports:

- `BLOCKED_WAIT` or `READY_FOR_SEPARATE_RISK_REVIEW`.
- Stable reason codes with plain-language explanations and the next verification step.
- Accepted evidence count, provider names, independent-source count, required and missing categories.
- Multi-timeframe, quote, spread, news and calendar status.
- `executionAuthorized: false` in every outcome.

## Interpretation

- `INSUFFICIENT_INDEPENDENT_SOURCES` means the system does not yet have the required distinct directional evidence providers. Price mirrors and reference quotes are not independent directional confirmation.
- `NEWS_STATUS_NOT_VERIFIED` means coverage cannot be certified. Empty or incomplete news/calendar results are UNKNOWN, not CLEAR.
- `INDEPENDENT_REFERENCE_NOT_VERIFIED` or `INDEPENDENT_REFERENCE_DIVERGENCE` are integrity vetoes, not directional signals.
- `MULTI_TIMEFRAME_NOT_ALIGNED`, stale timestamps, spread failures, missing liquidity evidence, and weak risk/reward remain explicit blockers.

A candidate can be technically interesting while the final result remains WAIT. The analyst must not invent entries, stop-losses, take-profits, news clearance, sentiment, institutional order flow or a confidence probability. Technical confidence is a quality score, not a probability of profit.

The AI explanation provider remains disabled by default. Enabling it may incur usage costs and therefore requires a separate explicit cost decision; no AI provider setting is enabled by this change. The structured deterministic diagnostics work without an AI provider call.
