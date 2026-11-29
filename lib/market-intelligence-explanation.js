const STALE_CODES = new Set([
  "STALE_OR_INVALID_EVIDENCE", "QUOTE_NOT_FRESH", "TICK_STALE",
  "MARKET_DATA_STALE", "CANDLE_DATA_STALE", "HIGHER_TIMEFRAME_DATA_STALE"
]);
const CONFLICT_CODES = new Set([
  "SIGNAL_CONFLICT_OR_WEAK_AGREEMENT", "NO_DIRECTIONAL_EDGE",
  "INDEPENDENT_REFERENCE_DIVERGENCE", "M5_TREND_CONFLICT",
  "HIGHER_TIMEFRAME_TREND_CONFLICT", "M1_MARKET_STRUCTURE_CONFLICT",
  "OPPOSING_LIQUIDITY_SWEEP", "EVIDENCE_DIRECTION_CONFLICT"
]);
const RISK_CODES = new Set([
  "SPREAD_TOO_WIDE", "RISK_REWARD_BELOW_MINIMUM",
  "HIGH_IMPACT_NEWS_BLACKOUT", "MARKET_NOT_VERIFIED_TRADABLE",
  "INDEPENDENT_REFERENCE_DIVERGENCE"
]);

const DEFINITIONS = Object.freeze({
  STALE_OR_INVALID_EVIDENCE: ["STALE_DATA", "One or more evidence items are stale, future-dated or have an invalid timestamp.", "Refresh the affected provider data and verify its timestamp before reassessing."],
  QUOTE_NOT_FRESH: ["STALE_DATA", "The market quote is not fresh enough for a decision.", "Fetch a new quote and confirm its provider timestamp and bid/ask."],
  TICK_STALE: ["STALE_DATA", "The latest tick is stale or outside the allowed age window.", "Wait for a fresh tick stream; do not reuse the old price."],
  MARKET_DATA_STALE: ["STALE_DATA", "Required market data is stale.", "Refresh the market data and confirm the source timestamp."],
  CANDLE_DATA_STALE: ["STALE_DATA", "The latest candle context is stale.", "Fetch a new completed candle set for the selected timeframe."],
  HIGHER_TIMEFRAME_DATA_STALE: ["STALE_DATA", "Higher-timeframe confirmation is stale.", "Refresh the higher-timeframe candles before comparing direction."],
  UNVERIFIED_EVIDENCE_SOURCE: ["MISSING_EVIDENCE", "At least one evidence item is not attested by a trusted server-side adapter.", "Connect or repair a trusted provider adapter; browser-supplied verification is not accepted."],
  EVIDENCE_CONTEXT_MISMATCH: ["MISSING_EVIDENCE", "Some evidence does not match the requested instrument or timeframe.", "Obtain evidence for the exact selected symbol and timeframe."],
  INSUFFICIENT_INDEPENDENT_SOURCES: ["MISSING_EVIDENCE", "There are not enough independent providers to corroborate the candidate.", "Add distinct, independently verified providers; duplicate feeds do not count as independent."],
  INSUFFICIENT_SIGNAL_CATEGORIES: ["MISSING_EVIDENCE", "The required breadth of evidence categories is incomplete.", "Supply the missing technical, multi-timeframe, price-action or liquidity evidence."],
  MISSING_TECHNICAL_CONFIRMATION: ["MISSING_EVIDENCE", "Technical confirmation is missing.", "Wait for a verified technical signal on the selected timeframe."],
  MISSING_MULTI_TIMEFRAME_CONFIRMATION: ["MISSING_EVIDENCE", "Higher-timeframe confirmation is missing.", "Fetch and validate the selected timeframe plus at least one higher timeframe."],
  MISSING_PRICE_ACTION_CONFIRMATION: ["MISSING_EVIDENCE", "Price-action confirmation is missing.", "Wait for a verified structure or price-action confirmation."],
  MISSING_LIQUIDITY_CONFIRMATION: ["MISSING_EVIDENCE", "Liquidity confirmation is missing.", "Wait for independently verified liquidity evidence; do not infer it from a price quote."],
  SPREAD_DATA_UNAVAILABLE: ["MISSING_EVIDENCE", "Spread data or its approved maximum is unavailable.", "Refresh bid/ask and configure a reviewed positive spread limit."],
  ENTRY_TRIGGER_NOT_CONFIRMED: ["ENTRY_NOT_CONFIRMED", "The required entry trigger has not been confirmed.", "Wait for the defined trigger on a completed candle and a fresh quote."],
  ENTRY_CANDLE_NOT_CLOSED: ["ENTRY_NOT_CONFIRMED", "The entry candle is still open or its close is unverified.", "Wait for the candle to close; do not treat an intrabar move as confirmation."],
  MULTI_TIMEFRAME_CONFIRMATION_UNAVAILABLE: ["MISSING_EVIDENCE", "The required higher-timeframe signal is unavailable or not confirmed.", "Fetch fresh completed candles and validate the higher-timeframe direction before reassessing."],
  SIGNAL_CONFLICT_OR_WEAK_AGREEMENT: ["CONFLICTING_DIRECTION", "Independent evidence disagrees or directional agreement is below threshold.", "Wait for sources to align; do not average conflicting directions into a trade."],
  NO_DIRECTIONAL_EDGE: ["CONFLICTING_DIRECTION", "The accepted evidence does not show a clear BUY or SELL advantage.", "Remain neutral until a measurable directional edge appears."],
  INDEPENDENT_REFERENCE_DIVERGENCE: ["CONFLICTING_DIRECTION", "The independent reference price diverges beyond the allowed tolerance.", "Wait for the reference and broker quote to converge or establish why they differ."],
  SPREAD_TOO_WIDE: ["RISK_OR_MARKET_BLOCK", "The current spread exceeds the configured limit.", "Wait for the spread to narrow; do not widen the limit just to force an entry."],
  RISK_REWARD_BELOW_MINIMUM: ["RISK_OR_MARKET_BLOCK", "The available reward-to-risk ratio is below the required minimum.", "Wait for a better setup or a valid plan meeting the minimum reward-to-risk."],
  HIGH_IMPACT_NEWS_BLACKOUT: ["RISK_OR_MARKET_BLOCK", "A high-impact news blackout is active.", "Wait until the verified blackout window has ended and risk status is reassessed."],
  NEWS_STATUS_NOT_VERIFIED: ["MISSING_EVIDENCE", "News/calendar clearance is UNKNOWN or unavailable; an empty feed is not proof of safety.", "Obtain a complete, timestamped clearance source. Keep WAIT while coverage is unknown."],
  MARKET_NOT_VERIFIED_TRADABLE: ["RISK_OR_MARKET_BLOCK", "The instrument is not verified as approved and tradable.", "Verify instrument approval and broker tradability before reassessment."],
  INDEPENDENT_REFERENCE_NOT_VERIFIED: ["MISSING_EVIDENCE", "The required independent reference check is unavailable or not fresh.", "Refresh the independent reference and verify its timestamp and deviation."],
  INVALID_EVIDENCE: ["MISSING_EVIDENCE", "The supplied evidence payload is invalid.", "Repair the provider adapter output and validate its schema."],
  CONFIDENCE_BELOW_THRESHOLD: ["MISSING_EVIDENCE", "The combined evidence quality score is below the configured minimum.", "Wait for stronger independently verified evidence; do not lower the threshold to force a signal."],
  INVALID_INSTRUMENT: ["MISSING_EVIDENCE", "The requested instrument identifier is invalid.", "Select a supported, approved instrument."],
  INVALID_TIMEFRAME: ["MISSING_EVIDENCE", "The requested timeframe is not supported.", "Select a supported timeframe and reload its candle history."],
  INVALID_QUALITY_CONFIGURATION: ["OTHER_BLOCKER", "The market-quality gate configuration is invalid.", "Correct the server-side gate configuration before reassessing."],
  EVIDENCE_LIMIT_EXCEEDED: ["MISSING_EVIDENCE", "The evidence payload exceeds the supported size limit.", "Reduce duplicate or excess evidence while preserving independent sources."]
});

const reasonDefinition = code => {
  if (DEFINITIONS[code]) return DEFINITIONS[code];
  if (code.startsWith("MISSING_")) {
    const label = code.slice(8).replace(/_CONFIRMATION$/, "").replaceAll("_", " ").toLowerCase();
    return ["MISSING_EVIDENCE", `Required ${label} evidence is missing.`, "Obtain verified evidence for this category before reassessing."];
  }
  if (STALE_CODES.has(code)) return ["STALE_DATA", "Required market evidence is stale.", "Refresh the affected source and verify its timestamp."];
  if (CONFLICT_CODES.has(code)) return ["CONFLICTING_DIRECTION", "Market evidence is conflicting.", "Wait for independent sources and structure to align."];
  if (RISK_CODES.has(code)) return ["RISK_OR_MARKET_BLOCK", "A market-quality or risk filter blocked the candidate.", "Resolve the named risk condition without weakening the safety limit."];
  if (code.startsWith("INSUFFICIENT_") || code.startsWith("UNVERIFIED_") || code.startsWith("EVIDENCE_")) {
    return ["MISSING_EVIDENCE", "Required evidence is incomplete or unverified.", "Repair or add trusted evidence from independent sources."];
  }
  return ["OTHER_BLOCKER", "A validation rule blocked this candidate.", "Inspect the reason code and correct the underlying input before reassessing."];
};

/** Deterministic, user-readable explanation for the market-intelligence gate. */
export function explainMarketDecision({ direction = "WAIT", reasons = [], risk = {}, audit = null } = {}) {
  const side = ["BUY", "SELL", "NEUTRAL", "WAIT"].includes(String(direction).toUpperCase())
    ? String(direction).toUpperCase() : "WAIT";
  const codes = [...new Set((Array.isArray(reasons) ? reasons : [])
    .filter(code => typeof code === "string" && code.trim()))];
  const blockers = codes.map(code => {
    const [category, explanation, nextAction] = reasonDefinition(code);
    return Object.freeze({ code, category, explanation, nextAction });
  });
  const categories = [...new Set(blockers.map(item => item.category))];
  const entryTriggerConfirmed = risk?.entryTriggerConfirmed === true;
  if (side !== "WAIT" && blockers.length === 0) {
    return Object.freeze({
      status: "READY_FOR_RISK_REVIEW",
      primaryCategory: "ENTRY_CONFIRMED",
      categories: Object.freeze(["ENTRY_CONFIRMED"]),
      summary: `${side} candidate confirmed by the configured analysis gates. It is ready for separate risk review only; this is not broker authorization or an executed trade.`,
      blockers: Object.freeze([]),
      evidenceAudit: audit && typeof audit === "object" ? audit : null,
      entryTriggerConfirmed,
      executionAuthorized: false
    });
  }
  const primaryOrder = ["STALE_DATA", "MISSING_EVIDENCE", "CONFLICTING_DIRECTION", "ENTRY_NOT_CONFIRMED", "RISK_OR_MARKET_BLOCK", "OTHER_BLOCKER"];
  const primaryCategory = primaryOrder.find(category => categories.includes(category)) || "OTHER_BLOCKER";
  const summaryByCategory = {
    STALE_DATA: "required market data is stale",
    MISSING_EVIDENCE: "required evidence or source verification is missing",
    CONFLICTING_DIRECTION: "independent evidence does not agree on direction",
    ENTRY_NOT_CONFIRMED: "the entry trigger or candle close is not confirmed",
    RISK_OR_MARKET_BLOCK: "a market-quality or risk limit blocks the candidate",
    OTHER_BLOCKER: "a validation rule blocks the candidate"
  };
  return Object.freeze({
    status: "WAIT",
    primaryCategory,
    categories: Object.freeze(categories),
    summary: `WAIT — ${summaryByCategory[primaryCategory] || "the setup is not confirmed"}.`,
    blockers: Object.freeze(blockers),
    evidenceAudit: audit && typeof audit === "object" ? audit : null,
    entryTriggerConfirmed,
    executionAuthorized: false
  });
}
