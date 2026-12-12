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
    marketData: { quoteStatus: "FRESH", quoteAsOf: "2026-11-26T12:00:00Z", spreadBps: 3, approvalStatus: "APPROVED_INSTRUMENT", multiTimeframeStatus: "ALIGNED", tradePlanStatus: "INDICATIVE_ONLY" },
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
  assert.ok(!summary.risk.flags.includes("INSTRUMENT_APPROVAL_UNVERIFIED"));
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


test("official monthly BLS macro is shown as context-only, never falsely marked fresh by retrieval time", () => {
  const summary = buildAnalystResearchSummary({
    instrument: "XAUUSD", analysedAt: "2026-12-09T12:00:00.000Z",
    officialMacro: {
      provider: "US_BUREAU_OF_LABOR_STATISTICS", status: "AVAILABLE",
      retrievedAt: "2026-12-09T11:59:59.000Z",
      observations: [
        { seriesId: "CUSR0000SA0", name: "US CPI", value: 325, unit: "index", observationPeriod: "2026-M10" }
      ],
      limitation: "Monthly observations are context only."
    }
  });
  const source = summary.sourceAudit.find(item => item.id === "official_bls_macro");
  assert.equal(source.status, "AVAILABLE");
  assert.equal(source.freshness, "CONTEXT_ONLY");
  assert.equal(source.ageMs, null);
  assert.deepEqual(source.dataPeriods, ["2026-M10"]);
  assert.equal(summary.fundamental.officialMacroObservations[0].observationPeriod, "2026-M10");
});


test("CFTC gold positioning is shown as weekly context-only and never as live order flow", () => {
  const summary = buildAnalystResearchSummary({
    instrument: "XAUUSD", analysedAt: "2026-12-09T12:00:00.000Z",
    cftcCot: {
      status: "AVAILABLE", provider: "US_COMMODITY_FUTURES_TRADING_COMMISSION",
      retrievedAt: "2026-12-09T11:59:00.000Z", reportDate: "2026-12-01",
      ageDays: 8.5, weeklyNetChange: -3000,
      observations: [{ reportDate: "2026-12-01", openInterest: 400000,
        managedMoneyLong: 90000, managedMoneyShort: 30000, managedMoneyNet: 60000 }],
      limitation: "Weekly positioning only."
    }
  });
  const source = summary.sourceAudit.find(item => item.id === "cftc_gold_cot");
  assert.equal(source.status, "AVAILABLE");
  assert.equal(source.freshness, "CONTEXT_ONLY");
  assert.equal(source.ageMs, null);
  assert.deepEqual(source.dataPeriods, ["2026-12-01"]);
  assert.equal(summary.fundamental.cftcGoldManagedMoneyNet, 60000);
  assert.equal(summary.execution.authorized, false);
});


test("official FOMC schedule appears as date-only context and cannot certify calendar clearance", () => {
  const summary = buildAnalystResearchSummary({
    instrument: "XAUUSD",
    fomcSchedule: {
      status: "AVAILABLE", provider: "FEDERAL_RESERVE_FOMC", checkedAt: "2026-12-09T12:00:00.000Z",
      meetings: [{ id: "FOMC-2027-01-26", name: "Federal Open Market Committee meeting",
        startDate: "2027-01-26", endDate: "2027-01-27", timeMode: "DATE_RANGE",
        tentative: true, currency: "USD", source: "Federal Reserve Board",
        sourceUrl: "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm" }]
    }
  });
  assert.equal(summary.fundamental.officialFomcStatus, "AVAILABLE");
  assert.equal(summary.fundamental.officialFomcMeetings[0].timeMode, "DATE_RANGE");
  assert.ok(summary.fundamental.upcomingAndBlackoutEvents.some(item => item.category === "FOMC_MEETING"));
  const source = summary.sourceAudit.find(item => item.id === "official_fomc_schedule");
  assert.equal(source.freshness, "CONTEXT_ONLY");
  assert.equal(summary.fundamental.calendarStatus, "UNKNOWN");
  assert.equal(summary.execution.authorized, false);
});


test("Treasury nominal and real yields are exposed only as daily context", () => {
  const summary = buildAnalystResearchSummary({
    instrument: "XAUUSD",
    treasuryYields: {
      status: "AVAILABLE", provider: "US_DEPARTMENT_OF_THE_TREASURY",
      retrievedAt: "2026-12-09T12:00:00.000Z", observationDate: "2026-12-08",
      observations: [{ observationDate: "2026-12-08", nominal10YearPercent: 4.2, real10YearPercent: 2.7 }],
      limitation: "Daily yields are context-only."
    }
  });
  const source = summary.sourceAudit.find(item => item.id === "treasury_yield_curve");
  assert.equal(source.status, "AVAILABLE");
  assert.equal(source.freshness, "CONTEXT_ONLY");
  assert.deepEqual(source.dataPeriods, ["2026-12-08"]);
  assert.equal(summary.fundamental.treasuryNominal10YearPercent, 4.2);
  assert.equal(summary.fundamental.treasuryReal10YearPercent, 2.7);
  assert.equal(summary.execution.authorized, false);
});


test("effective FOMC blackout does not overwrite original BiQuote source audit", () => {
  const summary = buildAnalystResearchSummary({
    instrument: "XAUUSD",
    calendarRisk: { status: "BLACKOUT", provider: "FEDERAL_RESERVE_FOMC", checkedAt: "2026-12-09T12:00:00.000Z",
      events: [{ name: "Federal Open Market Committee meeting", currency: "USD", time: "2026-12-08/2026-12-09", timeMode: "DATE_RANGE" }] },
    calendarSourceRisk: { status: "CLEAR", provider: "BIQUOTE", checkedAt: "2026-12-09T11:59:00.000Z" },
    newsRisk: { status: "BLACKOUT", provider: "SIGNED_EVIDENCE" },
    newsSourceRisk: { status: "UNKNOWN", provider: "GDELT_DOC_2_0", checkedAt: "2026-12-09T11:58:00.000Z" }
  });
  assert.equal(summary.fundamental.calendarStatus, "BLACKOUT");
  assert.equal(summary.sourceAudit.find(item => item.id === "biquote_calendar").provider, "BIQUOTE");
  assert.equal(summary.sourceAudit.find(item => item.id === "biquote_calendar").status, "CLEAR");
  assert.equal(summary.sourceAudit.find(item => item.id === "gdelt_risk").provider, "GDELT_DOC_2_0");
  assert.equal(summary.sourceAudit.find(item => item.id === "gdelt_risk").status, "UNKNOWN");
});


test("calendar deduplication removes duplicate provider copies but retains separate meeting dates", () => {
  const summary = buildAnalystResearchSummary({
    instrument: "XAUUSD",
    calendarRisk: {
      status: "UNKNOWN",
      upcomingEvents: [
        { name: "Federal Open Market Committee meeting", category: "FOMC_MEETING", currency: "USD", time: "2027-01-26T00:00:00Z" },
        { name: "Federal Open Market Committee meeting", category: "FOMC_MEETING", currency: "USD", time: "2027-01-26T05:00:00Z" },
        { name: "Federal Open Market Committee meeting", category: "FOMC_MEETING", currency: "USD", time: "2027-03-16T00:00:00Z" }
      ]
    }
  });
  const meetings = summary.fundamental.upcomingAndBlackoutEvents.filter(event => event.category === "FOMC_MEETING");
  assert.equal(meetings.length, 2);
  assert.equal(meetings[0].time, "2027-01-26T00:00:00Z");
  assert.equal(meetings[1].time, "2027-03-16T00:00:00Z");
});


test("research summary recognizes registry APPROVED_INSTRUMENT and blocks all other states", () => {
  for (const status of ["APPROVED_INSTRUMENT", "APPROVED"]) {
    const summary = buildAnalystResearchSummary({
      instrument: "EURUSD", marketData: { approvalStatus: status }
    });
    assert.ok(!summary.risk.flags.includes("INSTRUMENT_APPROVAL_UNVERIFIED"));
  }
  for (const status of ["BLOCKED", "PENDING", "UNKNOWN", null]) {
    const summary = buildAnalystResearchSummary({
      instrument: "EURUSD", marketData: { approvalStatus: status }
    });
    assert.ok(summary.risk.flags.includes("INSTRUMENT_APPROVAL_UNVERIFIED"));
  }
});
