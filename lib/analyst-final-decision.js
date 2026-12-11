const unique = values => [...new Set((Array.isArray(values) ? values : [])
  .filter(value => typeof value === "string" && value.trim())
  .map(value => value.trim()))];

/**
 * Produces the single decision block shown at the end of the analyst report.
 * It is explanatory research output only and never authorizes execution.
 */
export function buildAnalystFinalDecision({ direction, tradePlan, reasons = [], explanation, multiTimeframe, marketQuality } = {}) {
  const side = String(direction || "WAIT").toUpperCase();
  const plan = tradePlan && typeof tradePlan === "object" ? tradePlan : {};
  const validPlan = plan.status === "INDICATIVE_ONLY" &&
    ["BUY", "SELL"].includes(side) && plan.direction === side &&
    [plan.entry, plan.stopLoss, plan.takeProfit2].every(value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value)));
  if (!validPlan) {
    const why = unique([
      ...reasons,
      explanation,
      plan.reason,
      plan.status === "NO_DIRECTIONAL_SETUP" ? "No confirmed directional setup." : null,
      multiTimeframe?.status && multiTimeframe.status !== "ALIGNED"
        ? `Multi-timeframe confirmation: ${multiTimeframe.status} (${multiTimeframe.signalDirection || "unknown"} vs ${multiTimeframe.higherTimeframeDirection || "unknown"}).`
        : null,
      marketQuality?.spreadBps == null ? "Verified spread is unavailable." : null,
      marketQuality?.quoteStatus && marketQuality.quoteStatus !== "FRESH" ? "Executable quote is not fresh." : null
    ]);
    return {
      decision: "WAIT",
      entry: null, stopLoss: null, takeProfit: null, riskReward: null,
      reasons: why.length ? why : ["The quality gate did not approve a directional setup."],
      executionAuthorized: false,
      mode: "RESEARCH_ONLY"
    };
  }
  return {
    decision: side,
    entry: Number(plan.entry),
    stopLoss: Number(plan.stopLoss),
    takeProfit: Number(plan.takeProfit2),
    riskReward: Number(plan.riskReward2),
    entrySide: plan.entrySide || (side === "BUY" ? "ASK" : "BID"),
    reasons: unique([explanation, ...reasons,
      `Entry uses the current verified ${plan.entrySide || (side === "BUY" ? "ASK" : "BID")} quote.`,
      `Stop-loss is placed beyond the ATR-based invalidation distance; final target is ${plan.riskReward2}R.`
    ]),
    executionAuthorized: false,
    mode: "RESEARCH_ONLY",
    quoteAsOf: plan.quoteAsOf || null
  };
}
