import { analyseScalping } from "./scalping-engine.js";
import { SCALPING_STRATEGY_VERSION, MT5_DEMO_SCALPING_POLICY } from "./scalping-policy.js";
import { evaluateMt5MarketRiskGate, loadConfiguredIndependentEvidenceBundle } from "./mt5-market-risk-gate.js";
import { getGdeltNewsRiskStatus } from "./gdelt-news-risk.js";
import { getBiQuoteCalendarRiskStatus } from "./biquote-calendar-risk.js";
import { getXausGoldReference, compareGoldReference } from "./xaus-gold-reference.js";

const wait = reason => Object.freeze({ status: "WAIT", direction: "WAIT", reason, executionReady: false });
const norm = value => String(value || "").trim().toUpperCase().replace(/[\\s/.-]/g, "");

/**
 * Builds the same shared scalping decision used by the standalone EA, but
 * exclusively from an authenticated, fresh paired MT5 DEMO terminal snapshot.
 * The returned decision is not an order authorization; risk admission and
 * durable queueing remain separate, explicit steps.
 */
export async function buildMt5DemoServerDecision({
  binding, snapshot, instrument, env = process.env, now = () => Date.now(),
  analyse = analyseScalping,
  evaluateGate = evaluateMt5MarketRiskGate,
  getNewsRisk = getGdeltNewsRiskStatus,
  getCalendarRisk = getBiQuoteCalendarRiskStatus,
  getGoldReference = getXausGoldReference,
  compareGold = compareGoldReference,
  getIndependentEvidence = loadConfiguredIndependentEvidenceBundle
} = {}) {
  const observedNow = now();
  if (!binding || binding.accountMode !== "DEMO" || !binding.accountRef ||
      !snapshot || snapshot.accountRef !== binding.accountRef ||
      snapshot.accountMode !== "DEMO" || snapshot.accountCurrency !== "USD" ||
      !Number.isFinite(Date.parse(snapshot.timestamp)) ||
      observedNow - Date.parse(snapshot.timestamp) < -1000 ||
      observedNow - Date.parse(snapshot.timestamp) > 5000) {
    return wait("FRESH_PAIRED_USD_DEMO_SNAPSHOT_REQUIRED");
  }
  const symbol = snapshot.symbols?.find(item => item.symbol === instrument);
  if (!symbol || !Array.isArray(symbol.m1Candles) || !Array.isArray(symbol.m5Candles) ||
      !Array.isArray(symbol.m15Candles) || !Array.isArray(symbol.h1Candles) ||
      !Array.isArray(symbol.h4Candles)) return wait("COMPLETE_M1_M5_M15_H1_H4_HISTORY_REQUIRED");
  const quoteAt = Number(symbol.quoteTimeMsc);
  if (!Number.isSafeInteger(quoteAt) || quoteAt > observedNow + 1000 ||
      observedNow - quoteAt < -1000 || observedNow - quoteAt > 3000) {
    return wait("BROKER_QUOTE_STALE");
  }
  const tick = {
    source: "MT5", broker: "MT5", accountMode: "DEMO",
    accountRef: binding.accountRef, login: String(binding.brokerLogin),
    server: binding.brokerServer, instrument: symbol.symbol,
    bid: symbol.bid, ask: symbol.ask,
    receivedAt: new Date(observedNow).toISOString(),
    quoteAsOf: new Date(quoteAt).toISOString()
  };
  let analysis;
  try {
    analysis = analyse({
      instrument: symbol.symbol,
      candles: symbol.m1Candles,
      tick,
      trendCandles: symbol.m5Candles,
      contextCandles: {
        M15: symbol.m15Candles, H1: symbol.h1Candles, H4: symbol.h4Candles
      },
      now: observedNow,
      config: {
        requireLiquiditySweepContinuation:
          MT5_DEMO_SCALPING_POLICY.requireLiquiditySweepContinuation
      }
    });
  } catch {
    return wait("SHARED_SCALPING_ENGINE_REJECTED_MARKET_HISTORY");
  }
  if (!analysis || !["BUY", "SELL", "WAIT"].includes(analysis.direction)) {
    return wait("SHARED_SCALPING_ENGINE_INVALID_RESPONSE");
  }
  if (analysis.direction === "WAIT") return wait(analysis.reason || "NO_QUALIFIED_SETUP");
  if (analysis.marketDataSource !== "MT5" || analysis.brokerAccountRef !== binding.accountRef ||
      norm(analysis.instrument) !== norm(symbol.symbol) ||
      ![analysis.entry, analysis.stopLoss, analysis.takeProfit, analysis.riskReward].every(Number.isFinite) ||
      !Number.isFinite(Date.parse(analysis.signalAsOf || "")) ||
      !Number.isSafeInteger(analysis.signalCandleEpoch) ||
      analysis.signalCandleEpoch <= 0 ||
      analysis.signalCandleEpoch * 1000 > observedNow + 1000 ||
      observedNow - analysis.signalCandleEpoch * 1000 > 180000 ||
      Math.abs(Date.parse(analysis.signalAsOf) - quoteAt) > 1000 ||
      analysis.riskReward < 1.5 || analysis.riskReward > 3) {
    return wait("SHARED_STRATEGY_IDENTITY_OR_LEVELS_INVALID");
  }

  let gate;
  try {
    gate = await evaluateGate({
      accountRef: null,
      accountMode: "DEMO",
      instrument: symbol.symbol,
      direction: analysis.direction,
      confidence: analysis.confidence,
      signalAsOf: symbol.m1Candles.at(-1)?.epoch,
      bid: symbol.bid,
      ask: symbol.ask,
      quoteAsOf: new Date(quoteAt).toISOString(),
      riskReward: analysis.riskReward,
      now: observedNow,
      env,
      getNewsRisk,
      getCalendarRisk,
      getGoldReference,
      compareGold,
      getIndependentEvidence
    });
  } catch {
    return wait("INDEPENDENT_MARKET_RISK_GATE_UNAVAILABLE");
  }
  const nowUnix = Math.floor(observedNow / 1000);
  if (gate?.decision !== "ALLOW" || gate.allowEntries !== true ||
      gate.accountMode !== "DEMO" || gate.instrument !== symbol.symbol ||
      gate.executionAuthorized !== false ||
      gate.marketIntelligence?.direction !== analysis.direction ||
      !Number.isSafeInteger(gate.expiresAtUnix) ||
      gate.expiresAtUnix < nowUnix || gate.expiresAtUnix > nowUnix + 60) {
    return wait(gate?.reasons?.[0] || "MARKET_INTELLIGENCE_CLEARANCE_UNVERIFIED");
  }
  return Object.freeze({
    ...analysis,
    status: "DECISION",
    strategyVersion: SCALPING_STRATEGY_VERSION,
    marketGateExpiresAtUnix: gate.expiresAtUnix,
    executionReady: true,
    executionAuthorized: false
  });
}
