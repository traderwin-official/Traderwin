import { MT5_DEMO_SCALPING_POLICY } from "./scalping-policy.js";

const finite = Number.isFinite;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fail = reason => ({ admitted: false, reason });
function validFreshTimestamp(value, nowMs, maxAgeMs) {
  const timestamp = Date.parse(value || "");
  return finite(timestamp) && timestamp <= nowMs + 1000 && nowMs - timestamp >= -1000 &&
    nowMs - timestamp <= maxAgeMs;
}

/**
 * Final server-side admission gate for a website-originated MT5 DEMO entry.
 * Inputs must be assembled by the authenticated bridge service from its
 * paired-account snapshot, verified broker-day guard and server-side strategy
 * engine. Never pass request-body strategy levels into this function.
 */
export function admitMt5DemoEntry({
  binding, decision, snapshot, riskState, config, nowMs = Date.now()
} = {}) {
  if (!binding || binding.accountMode !== "DEMO" || !UUID_RE.test(binding.accountRef || "") ||
      !binding.userId) return fail("DEMO_BINDING_REQUIRED");
  if (!decision || decision.executionReady !== true || decision.executionAuthorized !== false ||
      !Number.isSafeInteger(decision.marketGateExpiresAtUnix) ||
      decision.marketGateExpiresAtUnix < Math.floor(nowMs / 1000) ||
      decision.marketDataSource !== "MT5" ||
      !Number.isSafeInteger(decision.signalCandleEpoch) || decision.signalCandleEpoch <= 0 ||
      decision.brokerAccountRef !== binding.accountRef ||
      !["BUY", "SELL"].includes(decision.direction)) return fail("SERVER_MT5_DECISION_REQUIRED");
  if (!snapshot || snapshot.accountRef !== binding.accountRef ||
      snapshot.accountMode !== "DEMO" || snapshot.accountCurrency !== "USD" ||
      !finite(snapshot.balance) || snapshot.balance <= 0 ||
      !finite(snapshot.equity) || snapshot.equity <= 0 ||
      !finite(snapshot.freeMargin) || snapshot.freeMargin <= 0 ||
      !validFreshTimestamp(snapshot.timestamp, nowMs, 5000) ||
      !Array.isArray(snapshot.positions) || !Array.isArray(snapshot.pendingOrders) || !Array.isArray(snapshot.symbols)) {
    return fail("FRESH_USD_DEMO_SNAPSHOT_REQUIRED");
  }
  if (!riskState || riskState.verified !== true ||
      riskState.accountRef !== binding.accountRef ||
      !finite(riskState.dailyLossPercent) || riskState.dailyLossPercent < 0 ||
      !finite(riskState.openRiskCurrency) || riskState.openRiskCurrency < 0) {
    return fail("VERIFIED_RISK_STATE_REQUIRED");
  }
  if (!config || !Array.isArray(config.approvedSymbols) ||
      !Number.isSafeInteger(config.magicNumber) || config.magicNumber <= 0 ||
      !finite(config.riskPercent) || config.riskPercent <= 0 || config.riskPercent > 0.5 ||
      !finite(config.maxTotalRiskPercent) || config.maxTotalRiskPercent <= 0 ||
      config.maxTotalRiskPercent > 2 ||
      !finite(config.dailyLossLimitPercent) || config.dailyLossLimitPercent <= 0 ||
      config.dailyLossLimitPercent > 2 ||
      !Number.isInteger(config.maxPositions) || config.maxPositions < 1 ||
      config.maxPositions > 15 ||
      !finite(config.maxSpreadPoints) || config.maxSpreadPoints <= 0 ||
      config.maxSpreadPoints > MT5_DEMO_SCALPING_POLICY.maxSpreadPoints) {
    return fail("SAFE_DEMO_POLICY_REQUIRED");
  }
  if (riskState.dailyLossPercent >= config.dailyLossLimitPercent) return fail("DAILY_LOSS_LIMIT_REACHED");
  const symbol = String(decision.instrument || "").trim();
  if (!config.approvedSymbols.includes(symbol)) return fail("INSTRUMENT_NOT_APPROVED");
  const quoteAt = Date.parse(decision.signalAsOf || "");
  if (!finite(quoteAt) || quoteAt > nowMs + 1000 || nowMs - quoteAt > 3000) {
    return fail("STRATEGY_QUOTE_STALE");
  }
  const market = snapshot.symbols.find(item => item.symbol === symbol);
  if (!market || !finite(market.bid) || !finite(market.ask) || market.bid <= 0 ||
      market.ask < market.bid || !finite(market.point) || market.point <= 0 ||
      !finite(market.tradeTickSize) || market.tradeTickSize <= 0 ||
      !finite(market.tradeTickValueLoss) || market.tradeTickValueLoss <= 0 ||
      !finite(market.volumeMin) || !finite(market.volumeMax) ||
      !finite(market.volumeStep) || market.volumeMin <= 0 ||
      market.volumeMax < market.volumeMin || market.volumeStep <= 0 ||
      market.tradeMode !== 4 || !Number.isInteger(market.stopsLevelPoints) || market.stopsLevelPoints < 0) {
    return fail("BROKER_SYMBOL_SPEC_UNAVAILABLE");
  }
  const quoteAtMs = Number(market.quoteTimeMsc);
  if (!Number.isSafeInteger(quoteAtMs) || quoteAtMs > nowMs + 1000 || nowMs - quoteAtMs > 3000) {
    return fail("BROKER_QUOTE_STALE");
  }
  const spreadPoints = (market.ask - market.bid) / market.point;
  if (!finite(spreadPoints) || spreadPoints > config.maxSpreadPoints) return fail("SPREAD_LIMIT_EXCEEDED");
  const entry = decision.direction === "BUY" ? market.ask : market.bid;
  const { stopLoss, takeProfit } = decision;
  if (![decision.entry, stopLoss, takeProfit, decision.riskReward].every(finite) ||
      decision.entry <= 0 || stopLoss <= 0 || takeProfit <= 0 ||
      Math.abs(decision.entry - entry) > market.point * 2 ||
      (decision.direction === "BUY" && !(stopLoss < entry && entry < takeProfit)) ||
      (decision.direction === "SELL" && !(takeProfit < entry && entry < stopLoss))) {
    return fail("STRATEGY_LEVELS_DO_NOT_MATCH_LIVE_QUOTE");
  }
  const stopDistance = Math.abs(entry - stopLoss);
  const actualRewardRisk = Math.abs(takeProfit - entry) / stopDistance;
  if (!finite(actualRewardRisk) || actualRewardRisk < 1.5 ||
      Math.abs(actualRewardRisk - decision.riskReward) > 0.02) {
    return fail("MINIMUM_REWARD_RISK_NOT_MET");
  }
  const ownedPositions = snapshot.positions.filter(position =>
    Number(position.magic) === config.magicNumber
  );
  const ownedPendingOrders = snapshot.pendingOrders.filter(order =>
    Number(order.magic) === config.magicNumber
  );
  if (ownedPositions.length + ownedPendingOrders.length >= config.maxPositions) {
    return fail("MAX_CONCURRENT_POSITIONS_REACHED");
  }
  const exposures = [...ownedPositions, ...ownedPendingOrders];
  if (exposures.some(item => item.stopRiskStatus !== "VERIFIED" ||
      !finite(item.stopRiskAccountCurrency) || item.stopRiskAccountCurrency < 0)) {
    return fail("OPEN_OR_PENDING_RISK_UNVERIFIED");
  }
  const calculatedOpenRisk = exposures.reduce((sum, item) =>
    sum + item.stopRiskAccountCurrency, 0);
  if (Math.abs(calculatedOpenRisk - riskState.openRiskCurrency) > 0.01) {
    return fail("OPEN_RISK_SNAPSHOT_MISMATCH");
  }
  const maxTotalRisk = snapshot.equity * config.maxTotalRiskPercent / 100;
  const entryRiskBudget = snapshot.equity * config.riskPercent / 100;
  const remainingRisk = Math.min(entryRiskBudget, maxTotalRisk - calculatedOpenRisk);
  if (!finite(remainingRisk) || remainingRisk <= 0) return fail("TOTAL_RISK_BUDGET_EXHAUSTED");
  const riskPerLot = stopDistance / market.tradeTickSize * market.tradeTickValueLoss;
  if (!finite(riskPerLot) || riskPerLot <= 0) return fail("BROKER_RISK_VALUATION_INVALID");
  const rawVolume = remainingRisk / riskPerLot;
  const steps = Math.floor((Math.min(rawVolume, market.volumeMax) + 1e-10) / market.volumeStep);
  const volume = Number((steps * market.volumeStep).toFixed(8));
  if (!finite(volume) || volume < market.volumeMin || volume > market.volumeMax) {
    return fail("RISK_BUDGET_BELOW_MINIMUM_LOT");
  }
  const reservedRisk = volume * riskPerLot;
  if (reservedRisk > remainingRisk + 0.01) return fail("CALCULATED_VOLUME_EXCEEDS_RISK_BUDGET");
  const minimumStopDistance = market.stopsLevelPoints * market.point;
  if (stopDistance + 1e-10 < minimumStopDistance ||
      Math.abs(takeProfit - entry) + 1e-10 < minimumStopDistance) {
    return fail("BROKER_MINIMUM_STOPS_DISTANCE_NOT_MET");
  }
  return Object.freeze({
    admitted: true,
    reason: "SERVER_STRATEGY_AND_DEMO_RISK_GATES_PASSED",
    command: Object.freeze({
      symbol, side: decision.direction, volume, expectedPrice: entry,
      stopLoss, takeProfit, magicNumber: config.magicNumber
    }),
    audit: Object.freeze({
      accountRef: binding.accountRef, accountMode: "DEMO", quoteAt: new Date(quoteAt).toISOString(),
      spreadPoints, actualRewardRisk, reservedRiskCurrency: reservedRisk,
      openRiskCurrency: calculatedOpenRisk, remainingRiskCurrency: remainingRisk,
      positions: ownedPositions.length, pendingOrders: ownedPendingOrders.length
    })
  });
}
