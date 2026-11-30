import test from "node:test";
import assert from "node:assert/strict";
import { buildAnalystResearchSummary } from "../lib/analyst-research-summary.js";

test("combines technical, calendar, headline and market-quality context in one research snapshot", () => {
  const summary = buildAnalystResearchSummary({
    instrument: "XAUUSD",
    timeframe: "M15",
    candidate: {
      direction: "BUY", confidence: 78, explanation: "Higher timeframe agrees.",
      multiTimeframe: { status: "ALIGNED", higherTimeframe: "H1", higherTimeframeDirection: "BUY" }
    },
    tradePlan: { status: "INDICATIVE_ONLY" },
    marketData: { quoteStatus: "FRESH", quoteAsOf: "2026-11-26T12:00:00Z", spreadBps: 3, approvalStatus: "APPROVED", multiTimeframeStatus: "ALIGNED", tradePlanStatus: "INDICATIVE_ONLY" },
    marketIntelligence: { decision: "NO_TRADE", direction: "WAIT", confidence: 0, reasons: ["NEWS_STATUS_NOT_VERIFIED"] },
    newsContext: { status: "HEADLINES_AVAILABLE", source: "GDELT_DOC_API", articles: [{ title: "Fed rate decision", domain: "news.test", publishedAt: "2026-11-26T11:00:00Z", macroTopic: "MONETARY_POLICY", relevance: { score: 100, level: "HIGH" }, tone: "UNCLASSIFIED" }] },
    newsRisk: { status: "UNKNOWN" },
    calendarRisk: { status: "UNKNOWN", events: [], upcomingEvents: [{ name: "US CPI", category: "INFLATION", currency: "USD", source: "BiQuote", time: "2026-11-26T15:00:00Z", timeMode: "EXACT", relevance: { score: 100, level: "HIGH" } }] },
    goldReference: { status: "AVAILABLE", price: 2650 },
    goldReferenceComparison: { status: "WITHIN_TOLERANCE", deviationBps: 12 },
    analysedAt: "2026-11-26T12:00:00Z"
  });
  assert.equal(summary.technical.candidateDirection, "BUY");
  assert.equal(summary.fundamental.upcomingAndBlackoutEvents[0].category, "INFLATION");
  assert.equal(summary.fundamental.contextualHeadlines[0].relevance.score, 100);
  assert.equal(summary.goldReference.deviationBps, 12);
  assert.ok(summary.risk.flags.includes("CALENDAR_CLEARANCE_UNVERIFIED"));
  assert.equal(summary.risk.marketGateDecision, "NO_TRADE");
  assert.equal(summary.execution.authorized, false);
  assert.equal(summary.execution.orderAction, "NONE");
});

test("does not turn absent providers into CLEAR or invent price levels", () => {
  const summary = buildAnalystResearchSummary({
    instrument: "EURUSD",
    candidate: {},
    marketData: {},
    marketIntelligence: {},
    newsContext: {},
    newsRisk: {},
    calendarRisk: {}
  });
  assert.equal(summary.fundamental.calendarStatus, "UNKNOWN");
  assert.equal(summary.fundamental.adverseNewsStatus, "UNKNOWN");
  assert.equal(summary.marketQuality.spreadBps, null);
  assert.ok(summary.risk.flags.includes("ADVERSE_NEWS_CLEARANCE_UNVERIFIED"));
  assert.ok(summary.risk.flags.includes("FRESH_EXECUTABLE_QUOTE_UNVERIFIED"));
  assert.equal(summary.execution.authorized, false);
});

test("never mixes XAUUSD reference prices into other instruments", () => {
  const summary = buildAnalystResearchSummary({
    instrument: "BTCUSD",
    goldReference: { status: "AVAILABLE", price: 2650 },
    goldReferenceComparison: { deviationBps: 10 }
  });
  assert.equal(summary.goldReference, null);
  assert.equal(summary.instrument, "BTCUSD");
});


test("flags a missing or divergent independent XAUUSD reference in the consolidated risk summary", () => {
  const missing = buildAnalystResearchSummary({
    instrument: "XAUUSD", marketData: { goldReferenceStatus: "UNKNOWN" }
  });
  assert.ok(missing.risk.flags.includes("INDEPENDENT_GOLD_REFERENCE_NOT_VERIFIED"));
  const divergent = buildAnalystResearchSummary({
    instrument: "XAUUSD", marketData: { goldReferenceStatus: "BLOCK" }
  });
  assert.ok(divergent.risk.flags.includes("INDEPENDENT_GOLD_REFERENCE_DIVERGENCE"));
  const notGold = buildAnalystResearchSummary({
    instrument: "EURUSD", marketData: { goldReferenceStatus: "UNKNOWN" }
  });
  assert.ok(!notGold.risk.flags.includes("INDEPENDENT_GOLD_REFERENCE_NOT_VERIFIED"));
});


test("deduplicates date-only events that appear in both blackout and upcoming calendar lists", () => {
  const sameEvent = {
    name: "US CPI", category: "INFLATION", currency: "USD",
    time: "2026-11-26T00:00:00.000Z", timeMode: "DATE"
  };
  const summary = buildAnalystResearchSummary({
    instrument: "XAUUSD",
    calendarRisk: {
      status: "BLACKOUT",
      events: [sameEvent],
      upcomingEvents: [sameEvent]
    }
  });
  assert.equal(summary.fundamental.upcomingAndBlackoutEvents.length, 1);
  assert.equal(summary.fundamental.upcomingAndBlackoutEvents[0].timing, "BLACKOUT_WINDOW");
});


test("source audit preserves provider status, timestamps, age and incomplete-feed limitations", () => {
  const analysedAt = "2026-11-26T12:01:00.000Z";
  const summary = buildAnalystResearchSummary({
    instrument: "EURUSD", analysedAt,
    marketData: { quoteStatus: "FRESH", quoteAsOf: "2026-11-26T12:00:30.000Z" },
    newsContext: { source: "GDELT_DOC_API", status: "HEADLINES_AVAILABLE", observedAt: "2026-11-26T12:00:00.000Z",
      limitations: ["No headlines does not mean no event."] },
    newsRisk: { provider: "GDELT_DOC_2_0", status: "UNKNOWN", checkedAt: "2026-11-26T12:00:10.000Z" },
    calendarRisk: { provider: "BIQUOTE", status: "UNKNOWN", checkedAt: "2026-11-26T12:00:20.000Z",
      requestedWindow: { from: "2026-11-26T11:59:00.000Z", to: "2026-11-27T12:00:00.000Z" } }
  });
  const quote = summary.sourceAudit.find(item => item.id === "deriv_quote");
  assert.equal(quote.ageMs, 30_000);
  assert.equal(quote.freshness, "FRESH");
  const calendar = summary.sourceAudit.find(item => item.id === "biquote_calendar");
  assert.equal(calendar.status, "UNKNOWN");
  assert.equal(calendar.requestedWindow.to, "2026-11-27T12:00:00.000Z");
  assert.ok(calendar.limitations[0].includes("completeness watermark"));
  assert.equal(summary.execution.authorized, false);
});


test("publishes a complete BUY recommendation only when gate and all five price levels agree", () => {
  const summary = buildAnalystResearchSummary({
    instrument: "EURUSD",
    tradePlan: { status: "INDICATIVE_ONLY", direction: "BUY", entry: 1.1, stopLoss: 1.09,
      takeProfit1: 1.115, takeProfit2: 1.12, takeProfit3: 1.13,
      riskReward1: 1.5, riskReward2: 2, riskReward3: 3, quoteAsOf: "2026-11-30T10:00:00Z" },
    marketIntelligence: { decision: "SIGNAL_READY_FOR_RISK_GATE", direction: "BUY", confidence: 80 }
  });
  assert.deepEqual(
    [summary.recommendation.action, summary.recommendation.entry, summary.recommendation.stopLoss,
      summary.recommendation.tp1, summary.recommendation.tp2, summary.recommendation.tp3],
    ["BUY", 1.1, 1.09, 1.115, 1.12, 1.13]
  );
});

test("forces WAIT with null levels when gate blocks or trade levels are incomplete", () => {
  const blocked = buildAnalystResearchSummary({
    instrument: "EURUSD",
    tradePlan: { status: "INDICATIVE_ONLY", direction: "BUY", entry: 1.1, stopLoss: 1.09,
      takeProfit1: 1.115, takeProfit2: 1.12, takeProfit3: 1.13 },
    marketIntelligence: { direction: "WAIT" }
  });
  assert.equal(blocked.recommendation.action, "WAIT");
  assert.equal(blocked.recommendation.entry, null);
  const incomplete = buildAnalystResearchSummary({
    instrument: "EURUSD",
    tradePlan: { status: "INDICATIVE_ONLY", direction: "SELL", entry: 1.1, stopLoss: 1.11,
      takeProfit1: 1.08, takeProfit2: 1.07 },
    marketIntelligence: { decision: "SIGNAL_READY_FOR_RISK_GATE", direction: "SELL" }
  });
  assert.equal(incomplete.recommendation.action, "WAIT");
  assert.equal(incomplete.recommendation.tp3, null);
});

test("rejects directionally invalid price ladders even when every level is positive", () => {
  const buyWithWrongStop = buildAnalystResearchSummary({
    instrument: "EURUSD",
    tradePlan: { status: "INDICATIVE_ONLY", direction: "BUY", entry: 1.1, stopLoss: 1.11,
      takeProfit1: 1.12, takeProfit2: 1.13, takeProfit3: 1.14 },
    marketIntelligence: { decision: "SIGNAL_READY_FOR_RISK_GATE", direction: "BUY" }
  });
  assert.equal(buyWithWrongStop.recommendation.action, "WAIT");
  assert.equal(buyWithWrongStop.recommendation.entry, null);

  const sellWithWrongTargetOrder = buildAnalystResearchSummary({
    instrument: "EURUSD",
    tradePlan: { status: "INDICATIVE_ONLY", direction: "SELL", entry: 1.1, stopLoss: 1.11,
      takeProfit1: 1.08, takeProfit2: 1.09, takeProfit3: 1.07 },
    marketIntelligence: { decision: "SIGNAL_READY_FOR_RISK_GATE", direction: "SELL" }
  });
  assert.equal(sellWithWrongTargetOrder.recommendation.action, "WAIT");
  assert.equal(sellWithWrongTargetOrder.recommendation.tp1, null);
});

test("publishes a directionally ordered SELL recommendation", () => {
  const summary = buildAnalystResearchSummary({
    instrument: "EURUSD",
    tradePlan: { status: "INDICATIVE_ONLY", direction: "SELL", entry: 1.1, stopLoss: 1.11,
      takeProfit1: 1.085, takeProfit2: 1.08, takeProfit3: 1.07 },
    marketIntelligence: { decision: "SIGNAL_READY_FOR_RISK_GATE", direction: "SELL" }
  });
  assert.equal(summary.recommendation.action, "SELL");
  assert.deepEqual(
    [summary.recommendation.tp1, summary.recommendation.tp2, summary.recommendation.tp3],
    [1.085, 1.08, 1.07]
  );
});

test("does not publish levels when gate decision is NO_TRADE even if direction is malformed as BUY", () => {
  const summary = buildAnalystResearchSummary({
    instrument: "EURUSD",
    tradePlan: { status: "INDICATIVE_ONLY", direction: "BUY", entry: 1.1, stopLoss: 1.09,
      takeProfit1: 1.115, takeProfit2: 1.12, takeProfit3: 1.13 },
    marketIntelligence: { decision: "NO_TRADE", direction: "BUY" }
  });
  assert.equal(summary.recommendation.action, "WAIT");
  assert.equal(summary.recommendation.entry, null);
  assert.equal(summary.recommendation.status, "NO_APPROVED_DIRECTION");
});
