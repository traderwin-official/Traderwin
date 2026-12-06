import { attestMarketEvidence, evaluateMarketConfluence } from "./market-intelligence.js";
import { getGdeltNewsRiskStatus } from "./gdelt-news-risk.js";
import { getBiQuoteCalendarRiskStatus } from "./biquote-calendar-risk.js";
import { getXausGoldReference, compareGoldReference } from "./xaus-gold-reference.js";

const SUPPORTED = ["XAUUSD", "XAGUSD", "EURUSD", "GBPUSD", "USDJPY", "USDCHF", "USDCAD", "AUDUSD", "NZDUSD", "BTCUSD", "ETHUSD"];
const finite = Number.isFinite;
const positive = value => finite(Number(value)) && Number(value) > 0;

export function canonicalMt5RiskSymbol(value) {
  const compact = String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return SUPPORTED.find(symbol => compact.startsWith(symbol) && compact.length - symbol.length <= 8) || null;
}

/**
 * Shared fail-closed market-intelligence veto for the website MT5 DEMO adapter
 * and the separate Tiger Scheme licensed MT5 DEMO EA. The terminal candidate
 * counts as one provider only; it cannot substitute for independent providers.
 */
export async function evaluateMt5MarketRiskGate({
  accountRef,
  accountMode = "DEMO",
  instrument,
  direction,
  confidence,
  signalAsOf,
  bid,
  ask,
  quoteAsOf,
  riskReward,
  now = Date.now(),
  env = process.env,
  getNewsRisk = getGdeltNewsRiskStatus,
  getCalendarRisk = getBiQuoteCalendarRiskStatus,
  getGoldReference = getXausGoldReference,
  compareGold = compareGoldReference,
  getIndependentEvidence = async () => []
} = {}) {
  const symbol = String(instrument || "").trim().toUpperCase();
  const riskInstrument = canonicalMt5RiskSymbol(symbol);
  const side = String(direction || "").trim().toUpperCase();
  const confidenceScore = Number(confidence);
  const quoteBid = Number(bid), quoteAsk = Number(ask);
  const observedNow = typeof now === "function" ? now() : now;
  const signalStamp = typeof signalAsOf === "number" ? signalAsOf * 1000 : Date.parse(signalAsOf || "");
  const quoteStamp = quoteAsOf ? Date.parse(quoteAsOf) : observedNow;
  if (accountMode !== "DEMO" || !riskInstrument ||
      !["BUY", "SELL"].includes(side) || !finite(confidenceScore) ||
      confidenceScore < 0 || confidenceScore > 100 ||
      !positive(quoteBid) || !positive(quoteAsk) || quoteAsk < quoteBid ||
      !positive(riskReward) || !finite(observedNow) ||
      !finite(quoteStamp) || quoteStamp > observedNow || observedNow - quoteStamp > 5_000 ||
      !finite(signalStamp) || signalStamp > observedNow || observedNow - signalStamp > 300_000) {
    return {
      schemaVersion: 1, accountRef: accountRef || null, accountMode: "DEMO",
      instrument: symbol, decision: "BLOCK", allowEntries: false,
      reasons: ["MT5_MARKET_GATE_INPUT_INVALID_OR_STALE"], executionAuthorized: false
    };
  }

  const checkedAt = new Date(observedNow).toISOString();
  const [newsRisk, calendarRisk, goldReference] = await Promise.all([
    getNewsRisk({ instrument: riskInstrument, now: observedNow }),
    getCalendarRisk({ instrument: riskInstrument, now: observedNow }),
    riskInstrument === "XAUUSD" ? getGoldReference({ now: observedNow }) : Promise.resolve(null)
  ]);
  const goldComparison = riskInstrument === "XAUUSD"
    ? compareGold({ brokerMid: (quoteBid + quoteAsk) / 2, reference: goldReference })
    : null;
  const newsCheckedAt = Date.parse(newsRisk?.checkedAt || "");
  const calendarCheckedAt = Date.parse(calendarRisk?.checkedAt || "");
  const newsFresh = finite(newsCheckedAt) && newsCheckedAt <= observedNow && observedNow - newsCheckedAt <= 15 * 60_000;
  const calendarFresh = finite(calendarCheckedAt) && calendarCheckedAt <= observedNow && observedNow - calendarCheckedAt <= 60_000;
  const newsClear = newsRisk?.status === "CLEAR";
  const calendarClear = calendarRisk?.status === "CLEAR";
  const goldPass = riskInstrument !== "XAUUSD" || goldComparison?.status === "PASS";
  const signalTime = new Date(signalStamp).toISOString();
  const spreadMid = (quoteBid + quoteAsk) / 2;
  const spreadBps = spreadMid > 0 ? ((quoteAsk - quoteBid) / spreadMid) * 10000 : null;
  const maxSpread = Number(env.SCALPING_MAX_SPREAD_BPS);
  const terminalEvidence = ["technical", "multi_timeframe", "price_action", "liquidity"].map(category =>
    attestMarketEvidence({
      category, direction: side, source: "MT5_TERMINAL", confidence: confidenceScore,
      instrument: riskInstrument,
      ...(category === "multi_timeframe" ? { timeframes: ["M5", "M15", "H1", "H4"] } : { timeframe: "M5" }),
      asOf: signalTime,
      detail: "License-bound or paired MT5 DEMO terminal candidate; one source, not independent external corroboration"
    })
  );
  const independentEvidence = await getIndependentEvidence({ instrument: riskInstrument, now: observedNow });
  const sharedGate = evaluateMarketConfluence({
    instrument: riskInstrument,
    timeframe: "M5",
    evidence: [...terminalEvidence, ...(Array.isArray(independentEvidence) ? independentEvidence : [])],
    market: { tradable: true, quoteFresh: true, candleClosed: true },
    risk: {
      spreadBps,
      maxSpreadBps: finite(maxSpread) && maxSpread > 0 ? maxSpread : null,
      riskReward: Number(riskReward),
      minimumRiskReward: 1.5,
      entryTriggerConfirmed: true,
      newsStatus: newsClear && calendarClear ? "CLEAR" : "UNKNOWN",
      highImpactNewsWindow: newsRisk?.status === "BLACKOUT" || calendarRisk?.status === "BLACKOUT",
      independentReferenceRequired: riskInstrument === "XAUUSD",
      independentReferenceStatus: riskInstrument === "XAUUSD" ? (goldComparison?.status || "UNKNOWN") : "NOT_APPLICABLE"
    },
    now: observedNow,
    maxAgeMs: 300_000
  });
  const allowEntries = newsClear && calendarClear && newsFresh && calendarFresh && goldPass &&
    sharedGate.decision === "SIGNAL_READY_FOR_RISK_GATE" && sharedGate.direction === side;
  const reasons = [...(sharedGate.reasons || [])];
  if (!newsClear) reasons.push(newsRisk?.status === "BLACKOUT" ? "ADVERSE_NEWS_BLACKOUT" : "NEWS_CLEARANCE_UNVERIFIED");
  if (!calendarClear) reasons.push(calendarRisk?.status === "BLACKOUT" ? "ECONOMIC_CALENDAR_BLACKOUT" : "CALENDAR_CLEARANCE_UNVERIFIED");
  if (!newsFresh || !calendarFresh) reasons.push("SOURCE_TIMESTAMP_STALE_OR_MISSING");
  if (!goldPass) reasons.push(goldComparison?.status === "BLOCK" ? "INDEPENDENT_GOLD_REFERENCE_DIVERGENCE" : "INDEPENDENT_GOLD_REFERENCE_UNVERIFIED");

  return {
    schemaVersion: 1,
    accountRef: accountRef || null,
    accountMode: "DEMO",
    instrument: symbol,
    riskInstrument,
    decision: allowEntries ? "ALLOW" : "BLOCK",
    allowEntries,
    checkedAt,
    expiresAtUnix: Math.floor(observedNow / 1000) + 30,
    sources: {
      news: { provider: newsRisk?.provider || "GDELT", status: newsRisk?.status || "UNKNOWN", checkedAt: newsRisk?.checkedAt || null },
      calendar: { provider: calendarRisk?.provider || "BIQUOTE", status: calendarRisk?.status || "UNKNOWN", checkedAt: calendarRisk?.checkedAt || null },
      independentGold: riskInstrument === "XAUUSD"
        ? { provider: goldReference?.provider || "XAUS", status: goldComparison?.status || "UNKNOWN",
            asOf: goldReference?.asOf || null, deviationBps: goldComparison?.deviationBps ?? null }
        : { status: "NOT_APPLICABLE" }
    },
    spreadBps,
    marketIntelligence: {
      decision: sharedGate.decision, direction: sharedGate.direction,
      confidence: sharedGate.confidence, categories: sharedGate.categories,
      independentSources: sharedGate.independentSources, reasons: sharedGate.reasons
    },
    reasons: [...new Set(reasons)],
    executionAuthorized: false,
    message: allowEntries
      ? "Shared market-intelligence quality gate passed. This response is not broker authorization."
      : "Entry blocked: shared evidence breadth, independent provider count, news/calendar clearance, spread, risk/reward or reference checks are incomplete. UNKNOWN is not CLEAR."
  };
}
