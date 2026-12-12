import { buildAnalystMacroContext } from "./analyst-macro-context.js";
const asArray = value => Array.isArray(value) ? value : [];
const cleanText = (value, max = 180) => typeof value === "string" ? value.trim().slice(0, max) : null;
const finite = value => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));

/**
 * Combines independently sourced analyst outputs into one auditable research
 * snapshot. This is presentation/context aggregation only: it never promotes
 * UNKNOWN to CLEAR and never authorizes execution.
 */
export function buildAnalystResearchSummary({
  instrument,
  timeframe,
  candidate,
  tradePlan,
  marketData,
  marketIntelligence,
  newsContext,
  newsRisk,
  newsSourceRisk,
  calendarRisk,
  calendarSourceRisk,
  goldReference,
  goldReferenceComparison,
  independentEvidence,
  officialMacro,
  beaMacro,
  cftcCot,
  fomcSchedule,
  treasuryYields,
  analysedAt
} = {}) {
  const symbol = cleanText(instrument, 24)?.toUpperCase() || "UNKNOWN";
  const technical = candidate && typeof candidate === "object" ? candidate : {};
  const gate = marketIntelligence && typeof marketIntelligence === "object" ? marketIntelligence : {};
  const headlines = asArray(newsContext?.articles).slice(0, 5).map(item => ({
    title: cleanText(item?.title, 240),
    source: cleanText(item?.domain, 120),
    publishedAt: cleanText(item?.publishedAt, 40),
    topic: cleanText(item?.macroTopic, 40) || "GENERAL_MARKET",
    relevance: item?.relevance && finite(item.relevance.score)
      ? { score: Number(item.relevance.score), level: cleanText(item.relevance.level, 12) || "UNKNOWN" }
      : { score: null, level: "UNKNOWN" },
    tone: cleanText(item?.tone, 32) || "UNCLASSIFIED"
  })).filter(item => item.title);
  const calendarSeen = new Set();
  const calendarEvents = [
    ...asArray(calendarRisk?.events).map(event => ({ ...event, timing: "BLACKOUT_WINDOW" })),
    ...asArray(calendarRisk?.upcomingEvents).map(event => ({ ...event, timing: "UPCOMING" })),
    ...asArray(fomcSchedule?.meetings).map(event => ({
      name: event.name, category: "FOMC_MEETING", currency: event.currency,
      source: event.source, time: event.startDate === event.endDate ? event.startDate : event.startDate + "/" + event.endDate,
      timeMode: event.timeMode, timing: "OFFICIAL_SCHEDULE_CONTEXT"
    }))
  ].filter(event => {
    const eventDate = [event?.startDate, event?.date, event?.time]
      .filter(value => typeof value === "string")
      .map(value => value.match(/\d{4}-\d{2}-\d{2}/g) || [])
      .find(dates => dates.length);
    const dateIdentity = eventDate ? eventDate.join("/") : "UNDATED";
    const key = [
      cleanText(event?.name, 180)?.toLowerCase() || "",
      cleanText(event?.currency, 8)?.toUpperCase() || "",
      cleanText(event?.category, 40)?.toUpperCase() || "",
      dateIdentity
    ].join("|");
    if (calendarSeen.has(key)) return false;
    calendarSeen.add(key);
    return true;
  }).slice(0, 10).map(event => ({
    name: cleanText(event?.name, 180),
    category: cleanText(event?.category, 40) || "OTHER_MACRO",
    currency: cleanText(event?.currency, 8),
    source: cleanText(event?.source, 120),
    time: cleanText(event?.time, 48),
    timeMode: cleanText(event?.timeMode, 24) || "UNKNOWN",
    timing: event.timing,
    relevance: event?.relevance && finite(event.relevance.score)
      ? { score: Number(event.relevance.score), level: cleanText(event.relevance.level, 12) || "UNKNOWN" }
      : { score: null, level: "UNKNOWN" }
  })).filter(event => event.name);
  const riskFlags = [];
  if (newsRisk?.status === "BLACKOUT") riskFlags.push("ADVERSE_NEWS_BLACKOUT");
  if (calendarRisk?.status === "BLACKOUT") riskFlags.push("ECONOMIC_CALENDAR_BLACKOUT");
  if (newsRisk?.status !== "CLEAR") riskFlags.push("ADVERSE_NEWS_CLEARANCE_UNVERIFIED");
  if (calendarRisk?.status !== "CLEAR") riskFlags.push("CALENDAR_CLEARANCE_UNVERIFIED");
  if (marketData?.quoteStatus !== "FRESH") riskFlags.push("FRESH_EXECUTABLE_QUOTE_UNVERIFIED");
  if (!["APPROVED_INSTRUMENT", "APPROVED"].includes(marketData?.approvalStatus)) {
    riskFlags.push("INSTRUMENT_APPROVAL_UNVERIFIED");
  }
  if (marketData?.multiTimeframeStatus !== "ALIGNED") riskFlags.push("MULTI_TIMEFRAME_NOT_ALIGNED");
  if (symbol === "XAUUSD" && marketData?.goldReferenceStatus !== "PASS") {
    riskFlags.push(marketData?.goldReferenceStatus === "BLOCK"
      ? "INDEPENDENT_GOLD_REFERENCE_DIVERGENCE"
      : "INDEPENDENT_GOLD_REFERENCE_NOT_VERIFIED");
  }
  for (const reason of asArray(gate?.reasons)) {
    if (typeof reason === "string" && !riskFlags.includes(reason)) riskFlags.push(reason);
  }
  const calendarStatus = cleanText(calendarRisk?.status, 20) || "UNKNOWN";
  const adverseNewsStatus = cleanText(newsRisk?.status, 20) || "UNKNOWN";
  const gold = symbol === "XAUUSD" ? {
    referenceStatus: cleanText(goldReference?.status, 24) || "UNKNOWN",
    referencePrice: finite(goldReference?.price) ? Number(goldReference.price) : null,
    deviationBps: finite(goldReferenceComparison?.deviationBps)
      ? Number(goldReferenceComparison.deviationBps) : null,
    comparisonStatus: cleanText(goldReferenceComparison?.status, 24) || "UNKNOWN",
    disclaimer: "Indicative independent reference; not an executable broker quote."
  } : null;
  const gateDecision = cleanText(gate?.decision, 40) || "UNKNOWN";
  const macroContext = buildAnalystMacroContext({ officialMacro, beaMacro, treasuryYields, cftcCot, headlines: asArray(newsContext?.articles) });
  const observationTime = Date.parse(analysedAt || "");
  const sourceRecord = ({ id, provider, status, observedAt, checkedAt, asOf, limitations, requestedWindow, contextOnly = false, dataPeriods = [] }) => {
    const stamp = Date.parse(observedAt || checkedAt || asOf || "");
    const ageMs = !contextOnly && Number.isFinite(observationTime) && Number.isFinite(stamp) && stamp <= observationTime
      ? observationTime - stamp : null;
    return {
      id, provider: cleanText(provider, 80) || "UNKNOWN",
      status: cleanText(status, 40) || "UNKNOWN",
      observedAt: cleanText(observedAt, 48),
      checkedAt: cleanText(checkedAt, 48),
      asOf: cleanText(asOf, 48),
      ageMs,
      freshness: contextOnly ? "CONTEXT_ONLY" : ageMs === null ? "UNVERIFIED" : ageMs <= 60_000 ? "FRESH" : ageMs <= 15 * 60_000 ? "AGING" : "STALE",
      dataPeriods: asArray(dataPeriods).filter(item => typeof item === "string").slice(0, 8),
      requestedWindow: requestedWindow && typeof requestedWindow === "object" ? requestedWindow : null,
      limitations: asArray(limitations).filter(item => typeof item === "string").slice(0, 5)
    };
  };
  const sourceAudit = [
    sourceRecord({ id: "deriv_candles", provider: "DERIV", status: marketData?.candleStatus || "AVAILABLE",
      asOf: marketData?.candleAsOf, limitations: ["Historical candles are research evidence, not executable quotes."] }),
    sourceRecord({ id: "deriv_quote", provider: "DERIV", status: marketData?.quoteStatus,
      asOf: marketData?.quoteAsOf, limitations: ["Public quote is indicative; execution requires separate broker-side validation."] }),
    sourceRecord({ id: "gdelt_context", provider: newsContext?.source, status: newsContext?.status,
      observedAt: newsContext?.observedAt, limitations: newsContext?.limitations }),
    sourceRecord({ id: "gdelt_risk", provider: newsSourceRisk?.provider || newsRisk?.provider,
      status: newsSourceRisk?.status || newsRisk?.status,
      checkedAt: newsSourceRisk?.checkedAt || newsRisk?.checkedAt, limitations: ["Headline search coverage is incomplete; UNKNOWN is not CLEAR."] }),
    sourceRecord({ id: "biquote_calendar", provider: calendarSourceRisk?.provider || calendarRisk?.provider,
      status: calendarSourceRisk?.status || calendarRisk?.status,
      checkedAt: calendarSourceRisk?.checkedAt || calendarRisk?.checkedAt,
      requestedWindow: calendarSourceRisk?.requestedWindow || calendarRisk?.requestedWindow,
      limitations: ["No provider completeness watermark; empty results cannot certify calendar clearance."] }),
    sourceRecord({ id: "official_bls_macro", provider: officialMacro?.provider || "US_BUREAU_OF_LABOR_STATISTICS",
      status: officialMacro?.status || "UNAVAILABLE", checkedAt: officialMacro?.retrievedAt, contextOnly: true,
      dataPeriods: asArray(officialMacro?.observations).map(item => cleanText(item?.observationPeriod, 16)).filter(Boolean),
      limitations: [officialMacro?.limitation || "Official macro observations are not configured."] }),
    sourceRecord({ id: "official_bea_macro", provider: beaMacro?.provider || "US_BUREAU_OF_ECONOMIC_ANALYSIS",
      status: beaMacro?.status || "UNAVAILABLE", checkedAt: beaMacro?.retrievedAt, contextOnly: true,
      dataPeriods: asArray(beaMacro?.observations).map(item => cleanText(item?.observationPeriod, 16)).filter(Boolean),
      limitations: [beaMacro?.limitation || "Official BEA PCE observations are not configured."] }),
    ...(symbol === "XAUUSD" ? [sourceRecord({ id: "treasury_yield_curve", provider: treasuryYields?.provider || "US_DEPARTMENT_OF_THE_TREASURY",
      status: treasuryYields?.status || "UNAVAILABLE", checkedAt: treasuryYields?.retrievedAt, contextOnly: true,
      dataPeriods: asArray(treasuryYields?.observations).map(item => cleanText(item?.observationDate, 16)).filter(Boolean),
      limitations: [treasuryYields?.limitation || "Official Treasury yield observations are not configured."] })] : []),
    ...(symbol === "XAUUSD" ? [sourceRecord({ id: "official_fomc_schedule", provider: fomcSchedule?.provider || "FEDERAL_RESERVE_FOMC",
      status: fomcSchedule?.status || "UNAVAILABLE", checkedAt: fomcSchedule?.checkedAt, contextOnly: true,
      dataPeriods: asArray(fomcSchedule?.meetings).map(item => cleanText(item?.startDate, 16)).filter(Boolean),
      limitations: [fomcSchedule?.limitation || "Official FOMC date-only schedule is not configured."] })] : []),
    ...(symbol === "XAUUSD" ? [sourceRecord({ id: "cftc_gold_cot", provider: cftcCot?.provider || "US_COMMODITY_FUTURES_TRADING_COMMISSION",
      status: cftcCot?.status || "UNAVAILABLE", checkedAt: cftcCot?.retrievedAt, contextOnly: true,
      dataPeriods: asArray(cftcCot?.observations).map(item => cleanText(item?.reportDate, 16)).filter(Boolean),
      limitations: [cftcCot?.limitation || "Weekly CFTC positioning is not configured."] })] : []),
    sourceRecord({ id: "independent_evidence", provider: independentEvidence?.provider || "SIGNED_MARKET_INTELLIGENCE",
      status: independentEvidence?.status || "UNAVAILABLE", checkedAt: independentEvidence?.checkedAt,
      limitations: independentEvidence?.status === "VERIFIED" ? [] : [independentEvidence?.reason || "Independent evidence is not configured or verified."] }),
    ...(symbol === "XAUUSD" ? [sourceRecord({ id: "independent_gold_reference", provider: goldReference?.provider || "XAUS_REFERENCE",
      status: goldReferenceComparison?.status || goldReference?.status, observedAt: goldReference?.observedAt,
      checkedAt: goldReference?.checkedAt, asOf: goldReference?.asOf,
      limitations: ["Indicative independent reference; discrepancy veto only, never a signal."] })] : [])
  ];
  return {
    schemaVersion: 1,
    instrument: symbol,
    timeframe: cleanText(timeframe, 8)?.toUpperCase() || "UNKNOWN",
    analysedAt: cleanText(analysedAt, 48),
    researchOnly: true,
    sourceAudit,
    technical: {
      candidateDirection: cleanText(technical?.direction, 12) || "WAIT",
      candidateConfidence: finite(technical?.confidence) ? Number(technical.confidence) : 0,
      multiTimeframeStatus: cleanText(technical?.multiTimeframe?.status, 40) || "UNKNOWN",
      higherTimeframe: cleanText(technical?.multiTimeframe?.higherTimeframe, 8),
      higherTimeframeDirection: cleanText(technical?.multiTimeframe?.higherTimeframeDirection, 12) || "UNKNOWN",
      marketStructure: technical?.indicators?.marketStructure || null,
      higherTimeframeMarketStructure: technical?.indicators?.higherTimeframeMarketStructure || null,
      allTimeframeMarketStructure: technical?.indicators?.allTimeframeMarketStructure || null,
      explanation: cleanText(technical?.explanation, 500)
    },
    fundamental: {
      calendarStatus,
      adverseNewsStatus,
      upcomingAndBlackoutEvents: calendarEvents,
      contextualHeadlines: headlines,
      headlineFeedStatus: cleanText(newsContext?.status, 32) || "UNKNOWN",
      headlineFeedSource: cleanText(newsContext?.source, 80) || "UNKNOWN",
      independentEvidenceStatus: cleanText(independentEvidence?.status, 24) || "UNAVAILABLE",
      independentProviderCount: asArray(independentEvidence?.independentSources).length,
      independentProviders: asArray(independentEvidence?.independentSources).slice(0, 10),
      officialMacroProvider: cleanText(officialMacro?.provider, 80) || "US_BUREAU_OF_LABOR_STATISTICS",
      officialMacroStatus: cleanText(officialMacro?.status, 24) || "UNAVAILABLE",
      officialMacroRetrievedAt: cleanText(officialMacro?.retrievedAt, 48),
      officialMacroObservations: asArray(officialMacro?.observations).slice(0, 8).map(item => ({
        seriesId: cleanText(item?.seriesId, 32), name: cleanText(item?.name, 100),
        category: cleanText(item?.category, 32), value: finite(item?.value) ? Number(item.value) : null,
        unit: cleanText(item?.unit, 48), observationPeriod: cleanText(item?.observationPeriod, 16),
        periodName: cleanText(item?.periodName, 20), footnotes: asArray(item?.footnotes).slice(0, 3)
      })),
      officialBeaProvider: cleanText(beaMacro?.provider, 80) || "US_BUREAU_OF_ECONOMIC_ANALYSIS",
      officialBeaStatus: cleanText(beaMacro?.status, 24) || "UNAVAILABLE",
      officialBeaRetrievedAt: cleanText(beaMacro?.retrievedAt, 48),
      officialBeaObservations: asArray(beaMacro?.observations).slice(0, 24).map(item => ({
        seriesId: cleanText(item?.seriesId, 48), name: cleanText(item?.name, 120),
        category: cleanText(item?.category, 32), value: finite(item?.value) ? Number(item.value) : null,
        unit: cleanText(item?.unit, 64), observationPeriod: cleanText(item?.observationPeriod, 16)
      })),
      treasuryYieldStatus: cleanText(treasuryYields?.status, 24) || "UNAVAILABLE",
      treasuryYieldObservationDate: cleanText(treasuryYields?.observationDate, 16),
      treasuryNominal10YearPercent: finite(treasuryYields?.observations?.at?.(-1)?.nominal10YearPercent) ? Number(treasuryYields.observations.at(-1).nominal10YearPercent) : null,
      treasuryReal10YearPercent: finite(treasuryYields?.observations?.at?.(-1)?.real10YearPercent) ? Number(treasuryYields.observations.at(-1).real10YearPercent) : null,
      treasuryNominal10YearDailyChange: finite(treasuryYields?.nominal10YearDailyChange) ? Number(treasuryYields.nominal10YearDailyChange) : null,
      treasuryReal10YearDailyChange: finite(treasuryYields?.real10YearDailyChange) ? Number(treasuryYields.real10YearDailyChange) : null,
      treasuryYieldObservations: asArray(treasuryYields?.observations).slice(-10).map(item => ({
        observationDate: cleanText(item?.observationDate, 16),
        nominal10YearPercent: finite(item?.nominal10YearPercent) ? Number(item.nominal10YearPercent) : null,
        real10YearPercent: finite(item?.real10YearPercent) ? Number(item.real10YearPercent) : null
      })),
      officialFomcStatus: cleanText(fomcSchedule?.status, 24) || "UNAVAILABLE",
      officialFomcCheckedAt: cleanText(fomcSchedule?.checkedAt, 48),
      officialFomcMeetings: asArray(fomcSchedule?.meetings).slice(0, 12).map(item => ({
        id: cleanText(item?.id, 40), name: cleanText(item?.name, 120),
        startDate: cleanText(item?.startDate, 16), endDate: cleanText(item?.endDate, 16),
        timeMode: cleanText(item?.timeMode, 20), tentative: item?.tentative === true,
        sourceUrl: cleanText(item?.sourceUrl, 240)
      })),
      cftcGoldCotStatus: cleanText(cftcCot?.status, 24) || "UNAVAILABLE",
      cftcGoldCotReportDate: cleanText(cftcCot?.reportDate, 16),
      cftcGoldCotAgeDays: finite(cftcCot?.ageDays) ? Number(cftcCot.ageDays) : null,
      cftcGoldManagedMoneyNet: finite(cftcCot?.observations?.[0]?.managedMoneyNet) ? Number(cftcCot.observations[0].managedMoneyNet) : null,
      cftcGoldManagedMoneyWeeklyNetChange: finite(cftcCot?.weeklyNetChange) ? Number(cftcCot.weeklyNetChange) : null,
      macroContext,
      cftcGoldCotObservations: asArray(cftcCot?.observations).slice(0, 2).map(item => ({
        reportDate: cleanText(item?.reportDate, 16), openInterest: finite(item?.openInterest) ? Number(item.openInterest) : null,
        managedMoneyLong: finite(item?.managedMoneyLong) ? Number(item.managedMoneyLong) : null,
        managedMoneyShort: finite(item?.managedMoneyShort) ? Number(item.managedMoneyShort) : null,
        managedMoneyNet: finite(item?.managedMoneyNet) ? Number(item.managedMoneyNet) : null
      }))
    },
    marketQuality: {
      quoteStatus: cleanText(marketData?.quoteStatus, 32) || "UNKNOWN",
      quoteAsOf: cleanText(marketData?.quoteAsOf, 48),
      spreadBps: finite(marketData?.spreadBps) ? Number(marketData.spreadBps) : null,
      instrumentApproval: cleanText(marketData?.approvalStatus, 32) || "UNKNOWN",
      tradePlanStatus: cleanText(marketData?.tradePlanStatus || tradePlan?.status, 32) || "UNKNOWN"
    },
    goldReference: gold,
    risk: {
      flags: [...new Set(riskFlags)],
      marketGateDecision: gateDecision,
      marketGateDirection: cleanText(gate?.direction, 12) || "WAIT",
      marketGateConfidence: finite(gate?.confidence) ? Number(gate.confidence) : 0
    },
    execution: {
      authorized: false,
      mode: "RESEARCH_ONLY",
      orderAction: "NONE",
      reason: "Research aggregation never authorizes broker or paper execution."
    },
    limitations: [
      "Macro relevance and headline topics are deterministic context labels, not causal impact or price direction.",
      "UNKNOWN source status is not CLEAR; missing or incomplete evidence remains a risk flag.",
      "Technical confidence is a quality score, not a probability of profit."
    ]
  };
}
