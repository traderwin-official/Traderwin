const REASON_TEXT = Object.freeze({
  INVALID_INSTRUMENT: "The requested instrument is not valid for analysis.",
  INVALID_TIMEFRAME: "The requested timeframe is not supported.",
  INVALID_EVIDENCE: "The evidence payload is malformed.",
  INVALID_QUALITY_CONFIGURATION: "The quality-gate configuration is invalid.",
  EVIDENCE_LIMIT_EXCEEDED: "The evidence set exceeded the safe processing limit.",
  UNVERIFIED_EVIDENCE_SOURCE: "At least one evidence item was not attested by a trusted server-side provider adapter.",
  EVIDENCE_CONTEXT_MISMATCH: "Evidence did not match the requested instrument or timeframe.",
  STALE_OR_INVALID_EVIDENCE: "At least one evidence timestamp was stale, future-dated or invalid.",
  INSUFFICIENT_SIGNAL_CATEGORIES: "Too few independent evidence categories are available.",
  INSUFFICIENT_INDEPENDENT_SOURCES: "Too few distinct providers independently support the candidate.",
  SPREAD_DATA_UNAVAILABLE: "Current spread or the reviewed maximum-spread threshold is unavailable.",
  SPREAD_TOO_WIDE: "The observed spread exceeds the configured maximum.",
  RISK_REWARD_BELOW_MINIMUM: "The indicative plan does not meet the minimum risk/reward threshold.",
  INDEPENDENT_REFERENCE_DIVERGENCE: "The independent price reference disagrees beyond the allowed tolerance.",
  INDEPENDENT_REFERENCE_NOT_VERIFIED: "The independent price reference is missing, stale or not verified.",
  ENTRY_TRIGGER_NOT_CONFIRMED: "The entry trigger is not confirmed by the required evidence.",
  HIGH_IMPACT_NEWS_BLACKOUT: "A high-impact news or calendar blackout is active.",
  NEWS_STATUS_NOT_VERIFIED: "News/calendar clearance is UNKNOWN; an empty or incomplete feed is not treated as CLEAR.",
  MARKET_NOT_VERIFIED_TRADABLE: "Instrument approval or tradability has not been verified.",
  QUOTE_NOT_FRESH: "The broker quote is missing, stale, future-dated or mismatched.",
  ENTRY_CANDLE_NOT_CLOSED: "The entry candle has not been verified as closed.",
  NO_DIRECTIONAL_EDGE: "The verified evidence does not produce a directional edge.",
  SIGNAL_CONFLICT_OR_WEAK_AGREEMENT: "Independent evidence is conflicting or directional agreement is below threshold.",
  CONFIDENCE_BELOW_THRESHOLD: "The evidence quality score is below the configured threshold.",
  MULTI_TIMEFRAME_NOT_ALIGNED: "The selected and higher timeframe signals do not agree or higher-timeframe confirmation is unavailable.",
  WAIT_REASON_UNAVAILABLE: "The gate returned WAIT without a detailed reason code; the result remains blocked until the decision can be audited."
});

const asArray = value => Array.isArray(value) ? value : [];
const clean = (value, max = 160) => typeof value === "string" ? value.trim().slice(0, max) : null;

/** Turn deterministic gate codes into an auditable, user-readable WAIT report. */
export function buildAnalystWaitDiagnostics({
  marketIntelligence,
  multiTimeframeStatus,
  marketData,
  newsRisk,
  calendarRisk
} = {}) {
  const gate = marketIntelligence && typeof marketIntelligence === "object" ? marketIntelligence : {};
  const reasons = [...new Set(asArray(gate.reasons).filter(item => typeof item === "string"))];
  if (String(gate.direction || "WAIT").toUpperCase() === "WAIT" && reasons.length === 0) {
    reasons.push("WAIT_REASON_UNAVAILABLE");
  }
  if (multiTimeframeStatus && multiTimeframeStatus !== "ALIGNED" &&
      !reasons.includes("MULTI_TIMEFRAME_NOT_ALIGNED")) reasons.push("MULTI_TIMEFRAME_NOT_ALIGNED");
  const explanations = reasons.map(code => ({
    code,
    explanation: REASON_TEXT[code] || "A deterministic market-quality check did not pass.",
    nextCheck: code === "NEWS_STATUS_NOT_VERIFIED"
      ? "Verify complete, timestamped news and calendar coverage before reassessing."
      : code === "INSUFFICIENT_INDEPENDENT_SOURCES"
        ? "Connect distinct, independently verified providers; do not count quote mirrors as directional sources."
        : code === "SPREAD_DATA_UNAVAILABLE" || code === "SPREAD_TOO_WIDE"
          ? "Verify a fresh bid/ask spread and a reviewed maximum-spread threshold."
          : code === "MULTI_TIMEFRAME_NOT_ALIGNED"
            ? "Wait for the selected and higher timeframe signals to align."
            : code === "INDEPENDENT_REFERENCE_NOT_VERIFIED" || code === "INDEPENDENT_REFERENCE_DIVERGENCE"
              ? "Recheck both fresh reference prices and their timestamps."
              : "Re-evaluate only after the named evidence or risk condition is verified."
  }));
  const accepted = asArray(gate.acceptedEvidence);
  const sources = [...new Set(accepted.map(item => clean(item?.source, 100)).filter(Boolean))];
  const status = String(gate.direction || "WAIT").toUpperCase() === "WAIT" || reasons.length
    ? "BLOCKED_WAIT" : "READY_FOR_SEPARATE_RISK_REVIEW";
  return Object.freeze({
    status,
    direction: status === "BLOCKED_WAIT" ? "WAIT" : String(gate.direction).toUpperCase(),
    reasonCount: explanations.length,
    reasons: explanations,
    evidence: {
      acceptedCount: accepted.length,
      independentSources: sources,
      independentSourceCount: sources.length,
      categoryCount: asArray(gate.categories).length,
      requiredCategories: asArray(gate.audit?.requiredCategories),
      missingCategories: asArray(gate.audit?.missingCategories),
      minimumIndependentSources: gate.audit?.minimumIndependentSources ?? null,
      rejectedEvidence: gate.audit?.rejectedEvidence || {},
      freshness: gate.audit?.freshness || null
    },
    checks: {
      multiTimeframe: clean(multiTimeframeStatus, 32) || "UNKNOWN",
      quote: clean(marketData?.quoteStatus, 32) || "UNKNOWN",
      spreadBps: Number.isFinite(marketData?.spreadBps) ? marketData.spreadBps : null,
      news: clean(newsRisk?.status, 24) || "UNKNOWN",
      calendar: clean(calendarRisk?.status, 24) || "UNKNOWN"
    },
    executionAuthorized: false,
    explanation: status === "BLOCKED_WAIT"
      ? "WAIT is the active decision. No order was opened, modified or closed."
      : "Analysis passed the research gate only; separate account, risk and broker authorization is still required."
  });
}
