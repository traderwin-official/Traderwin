const unique = values => [...new Set((Array.isArray(values) ? values : [])
  .filter(value => typeof value === "string" && value.trim())
  .map(value => value.trim()))];
const finiteLevel = value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));

/**
 * Produces the final reasoned BUY / SELL / WAIT summary.
 * A directional summary requires every upstream gate and price-level check to pass.
 * This is research output only; it never authorizes execution.
 */
export function buildAnalystFinalDecision({
  direction, tradePlan, reasons = [], explanation, multiTimeframe,
  marketQuality, marketGateDecision, marketGateReasons = []
} = {}) {
  const side = String(direction || "WAIT").toUpperCase();
  const plan = tradePlan && typeof tradePlan === "object" ? tradePlan : {};
  const entry = Number(plan.entry);
  const stop = Number(plan.stopLoss);
  const target = Number(plan.takeProfit2);
  const rr = Number(plan.riskReward2);
  const levelsValid = finiteLevel(plan.entry) && finiteLevel(plan.stopLoss) &&
    finiteLevel(plan.takeProfit2) && finiteLevel(plan.riskReward2) &&
    Number.isFinite(rr) && rr >= 1.5 && entry > 0 && stop > 0 && target > 0 &&
    (side === "BUY" ? stop < entry && target > entry : side === "SELL" ? stop > entry && target < entry : false) &&
    Math.abs((Math.abs(target - entry) / Math.abs(entry - stop)) - rr) <= 0.02;
  const spread = Number(marketQuality?.spreadBps);
  const maxSpread = Number(marketQuality?.maxSpreadBps);
  const spreadValid = marketQuality?.spreadBps !== null && marketQuality?.spreadBps !== undefined &&
    marketQuality?.maxSpreadBps !== null && marketQuality?.maxSpreadBps !== undefined &&
    Number.isFinite(spread) && Number.isFinite(maxSpread) && spread >= 0 && maxSpread > 0 && spread <= maxSpread;
  const gateReasons = unique([...reasons, ...marketGateReasons]);
  const blockers = [];
  if (marketGateDecision !== "SIGNAL_READY_FOR_RISK_GATE") blockers.push("MARKET_QUALITY_GATE_NOT_PASSED");
  if (gateReasons.length) blockers.push(...gateReasons);
  if (plan.status !== "INDICATIVE_ONLY") blockers.push(plan.reason || "TRADE_PLAN_UNAVAILABLE");
  if (!levelsValid) blockers.push("ENTRY_STOP_LOSS_TAKE_PROFIT_OR_RISK_REWARD_INVALID");
  if (marketQuality?.quoteStatus !== "FRESH") blockers.push("FRESH_EXECUTABLE_QUOTE_UNVERIFIED");
  // The approval registry returns APPROVED_INSTRUMENT after validating the exact broker/symbol row.
  // Accept the canonical registry status (and the older normalized APPROVED alias).
  if (!["APPROVED_INSTRUMENT", "APPROVED"].includes(marketQuality?.approvalStatus)) {
    blockers.push("INSTRUMENT_APPROVAL_UNVERIFIED");
  }
  if (marketQuality?.multiTimeframeStatus !== "ALIGNED") blockers.push("MULTI_TIMEFRAME_NOT_ALIGNED");
  if (!spreadValid) blockers.push("SPREAD_MISSING_OR_ABOVE_LIMIT");
  const valid = ["BUY", "SELL"].includes(side) && plan.direction === side &&
    blockers.length === 0;
  if (!valid) {
    const why = unique([
      ...blockers,
      explanation,
      plan.reason,
      multiTimeframe?.status && multiTimeframe.status !== "ALIGNED"
        ? `Multi-timeframe confirmation: ${multiTimeframe.status} (${multiTimeframe.signalDirection || "unknown"} vs ${multiTimeframe.higherTimeframeDirection || "unknown"}).`
        : null
    ]);
    return {
      decision: "WAIT",
      entry: null, stopLoss: null, takeProfit: null, riskReward: null,
      reasons: why.length ? why : ["The quality gate did not approve a directional setup."],
      executionAuthorized: false,
      mode: "RESEARCH_ONLY"
    };
  }
  const sideOfQuote = plan.entrySide || (side === "BUY" ? "ASK" : "BID");
  return {
    decision: side,
    entry,
    stopLoss: stop,
    takeProfit: target,
    riskReward: rr,
    entrySide: sideOfQuote,
    reasons: unique([
      explanation,
      ...gateReasons,
      `Multi-timeframe structure is aligned for ${side}.`,
      `Entry uses the fresh verified ${sideOfQuote} quote.`,
      `Stop-loss is placed 1.5 ATR from entry; take-profit is the final ${rr}R target.`,
      `Spread ${spread.toFixed(2)} bps is within the configured ${maxSpread.toFixed(2)} bps limit.`
    ]),
    executionAuthorized: false,
    mode: "RESEARCH_ONLY",
    quoteAsOf: plan.quoteAsOf || null
  };
}
