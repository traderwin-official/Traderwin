import { createHmac, timingSafeEqual } from "node:crypto";
import { attestMarketEvidence, evaluateMarketConfluence } from "./market-intelligence.js";
import { getGdeltNewsRiskStatus } from "./gdelt-news-risk.js";
import { getBiQuoteCalendarRiskStatus } from "./biquote-calendar-risk.js";
import { getXausGoldReference, compareGoldReference } from "./xaus-gold-reference.js";

const SUPPORTED = ["XAUUSD", "XAGUSD", "EURUSD", "GBPUSD", "USDJPY", "USDCHF", "USDCAD", "AUDUSD", "NZDUSD", "BTCUSD", "ETHUSD"];
const finite = Number.isFinite;
const positive = value => finite(Number(value)) && Number(value) > 0;

export function canonicalMt5RiskSymbol(value) {
  const compact = String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!compact || compact.length > 32) return null;
  // Accept short broker prefixes/suffixes only when exactly one canonical
  // instrument matches. Never guess aliases such as GOLD or reverse pairs.
  const matches = SUPPORTED.filter(symbol => {
    const at = compact.indexOf(symbol);
    return at >= 0 && compact.length - symbol.length <= 8;
  });
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Shared fail-closed market-intelligence veto for the website MT5 DEMO adapter
 * and the separate Tiger Scheme licensed MT5 DEMO EA. The terminal candidate
 * counts as one provider only; it cannot substitute for independent providers.
 */
const INDEPENDENT_CATEGORIES = new Set([
  "technical", "multi_timeframe", "price_action", "liquidity", "order_flow",
  "sentiment", "news", "volatility", "fundamental"
]);
const INDEPENDENT_DIRECTIONS = new Set(["BUY", "SELL", "NEUTRAL"]);

/**
 * Authenticated independent-evidence feed adapter. A configured provider must
 * return a complete, signed evidence envelope; missing config, stale data,
 * invalid signatures or fewer than three allowlisted sources return no evidence.
 */
export async function loadConfiguredIndependentEvidenceBundle({
  instrument, now = Date.now(), env = process.env, fetchImpl = globalThis.fetch
} = {}) {
  const empty = { evidence: [], newsRisk: null, calendarRisk: null };
  const endpoint = String(env.MT5_INDEPENDENT_EVIDENCE_URL || "").trim();
  const token = String(env.MT5_INDEPENDENT_EVIDENCE_API_TOKEN || "").trim();
  const secret = String(env.MT5_INDEPENDENT_EVIDENCE_HMAC_SECRET || "");
  const allowedSources = String(env.MT5_INDEPENDENT_EVIDENCE_SOURCES || "")
    .split(",").map(value => value.trim()).filter(Boolean);
  if (!endpoint || !token || secret.length < 32 || allowedSources.length < 3 ||
      new Set(allowedSources).size !== allowedSources.length || typeof fetchImpl !== "function") return empty;
  let url;
  try { url = new URL(endpoint); } catch { return empty; }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return empty;
  try {
    const response = await fetchImpl(url.toString(), {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ schema: "YT_INDEPENDENT_EVIDENCE_REQUEST_V1", instrument, timeframe: "M5", requestedAt: new Date(now).toISOString() }),
      signal: AbortSignal.timeout(5000)
    });
    if (!response?.ok || !String(response.headers?.get?.("content-type") || "").toLowerCase().includes("application/json")) return empty;
    const envelope = await response.json();
    const signedPayload = typeof envelope?.signedPayload === "string" ? envelope.signedPayload : "";
    const signature = typeof envelope?.signature === "string" ? envelope.signature.toLowerCase() : "";
    if (!signedPayload || !/^[a-f0-9]{64}$/.test(signature)) return empty;
    const expected = createHmac("sha256", secret).update(signedPayload, "utf8").digest();
    const supplied = Buffer.from(signature, "hex");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return empty;
    const payload = JSON.parse(signedPayload);
    const checkedAt = Date.parse(payload?.checkedAt || "");
    if (payload?.schema !== "YT_INDEPENDENT_EVIDENCE_V1" || payload?.completeness !== "COMPLETE" ||
        String(payload?.instrument || "").toUpperCase() !== instrument ||
        !finite(checkedAt) || checkedAt > now || now - checkedAt > 60_000 ||
        !Array.isArray(payload.evidence) || payload.evidence.length < 3 || payload.evidence.length > 20) return empty;
    const accepted = [];
    const seenSources = new Set();
    for (const item of payload.evidence) {
      const source = typeof item?.source === "string" ? item.source.trim() : "";
      const category = String(item?.category || "").trim().toLowerCase();
      const direction = String(item?.direction || "").trim().toUpperCase();
      const confidence = Number(item?.confidence);
      const asOf = Date.parse(item?.asOf || "");
      if (!source || source === "MT5_TERMINAL" || !allowedSources.includes(source) ||
          !INDEPENDENT_CATEGORIES.has(category) || !INDEPENDENT_DIRECTIONS.has(direction) ||
          !finite(confidence) || confidence < 0 || confidence > 100 ||
          !finite(asOf) || asOf > now || now - asOf > 300_000 || seenSources.has(source)) return empty;
      seenSources.add(source);
      const evidence = { category, direction, source, confidence, instrument, asOf: new Date(asOf).toISOString(),
        detail: typeof item.detail === "string" ? item.detail.slice(0, 240) : "Authenticated independent provider evidence" };
      if (category === "multi_timeframe") {
        if (!Array.isArray(item.timeframes)) return empty;
        evidence.timeframes = item.timeframes.map(value => String(value || "").trim().toUpperCase());
      } else if (["technical", "price_action", "liquidity", "order_flow", "volatility"].includes(category)) {
        evidence.timeframe = String(item.timeframe || "M5").trim().toUpperCase();
      }
      accepted.push(attestMarketEvidence(evidence));
    }
    const validateRiskClearance = value => {
      if (!value || !["CLEAR", "BLACKOUT", "UNKNOWN"].includes(value.status)) return null;
      const stamp = Date.parse(value.checkedAt || "");
      const sources = Array.isArray(value.sources) ? value.sources : [];
      const sourcesValid = sources.length > 0 && sources.every(source =>
        typeof source === "string" && allowedSources.includes(source));
      const fresh = finite(stamp) && stamp <= now && now - stamp <= 60_000;
      if (!fresh || !sourcesValid || (value.status === "CLEAR" && value.completeness !== "COMPLETE")) return null;
      return { provider: "SIGNED_INDEPENDENT_EVIDENCE_FEED", status: value.status,
        checkedAt: new Date(stamp).toISOString(), completeness: value.completeness === "COMPLETE" ? "COMPLETE" : "UNKNOWN",
        sources: [...new Set(sources)] };
    };
    const newsRisk = validateRiskClearance(payload.newsRisk);
    const calendarRisk = validateRiskClearance(payload.calendarRisk);
    if (seenSources.size < 3 || !newsRisk || !calendarRisk) return empty;
    return { evidence: accepted, newsRisk, calendarRisk };
  } catch { return empty; }
}

export async function loadConfiguredIndependentEvidence(args = {}) {
  const bundle = await loadConfiguredIndependentEvidenceBundle(args);
  return bundle.evidence;
}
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
  getIndependentEvidence = loadConfiguredIndependentEvidenceBundle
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
  const independentBundle = await getIndependentEvidence({ instrument: riskInstrument, now: observedNow, env });
  const independentEvidence = Array.isArray(independentBundle) ? independentBundle :
    Array.isArray(independentBundle?.evidence) ? independentBundle.evidence : [];
  const independentNewsRisk = Array.isArray(independentBundle) ? null : independentBundle?.newsRisk;
  const independentCalendarRisk = Array.isArray(independentBundle) ? null : independentBundle?.calendarRisk;
  // A built-in BLACKOUT always wins. A signed, complete, fresh independent
  // feed may replace UNKNOWN, but never override a known blackout.
  const effectiveNewsRisk = newsRisk?.status === "BLACKOUT" ? newsRisk :
    independentNewsRisk?.status === "BLACKOUT" ? independentNewsRisk :
      newsRisk?.status === "CLEAR" ? newsRisk :
        independentNewsRisk?.status === "CLEAR" ? independentNewsRisk : newsRisk;
  const effectiveCalendarRisk = calendarRisk?.status === "BLACKOUT" ? calendarRisk :
    independentCalendarRisk?.status === "BLACKOUT" ? independentCalendarRisk :
      calendarRisk?.status === "CLEAR" ? calendarRisk :
        independentCalendarRisk?.status === "CLEAR" ? independentCalendarRisk : calendarRisk;
  const newsCheckedAt = Date.parse(effectiveNewsRisk?.checkedAt || "");
  const calendarCheckedAt = Date.parse(effectiveCalendarRisk?.checkedAt || "");
  const newsFresh = finite(newsCheckedAt) && newsCheckedAt <= observedNow &&
    observedNow - newsCheckedAt <= (effectiveNewsRisk?.provider === "SIGNED_INDEPENDENT_EVIDENCE_FEED" ? 60_000 : 15 * 60_000);
  const calendarFresh = finite(calendarCheckedAt) && calendarCheckedAt <= observedNow && observedNow - calendarCheckedAt <= 60_000;
  const newsClear = effectiveNewsRisk?.status === "CLEAR";
  const calendarClear = effectiveCalendarRisk?.status === "CLEAR";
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
      highImpactNewsWindow: effectiveNewsRisk?.status === "BLACKOUT" || effectiveCalendarRisk?.status === "BLACKOUT",
      independentReferenceRequired: riskInstrument === "XAUUSD",
      independentReferenceStatus: riskInstrument === "XAUUSD" ? (goldComparison?.status || "UNKNOWN") : "NOT_APPLICABLE"
    },
    now: observedNow,
    maxAgeMs: 300_000
  });
  const allowEntries = newsClear && calendarClear && newsFresh && calendarFresh && goldPass &&
    sharedGate.decision === "SIGNAL_READY_FOR_RISK_GATE" && sharedGate.direction === side;
  const reasons = [...(sharedGate.reasons || [])];
  if (!newsClear) reasons.push(effectiveNewsRisk?.status === "BLACKOUT" ? "ADVERSE_NEWS_BLACKOUT" : "NEWS_CLEARANCE_UNVERIFIED");
  if (!calendarClear) reasons.push(effectiveCalendarRisk?.status === "BLACKOUT" ? "ECONOMIC_CALENDAR_BLACKOUT" : "CALENDAR_CLEARANCE_UNVERIFIED");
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
      news: { provider: effectiveNewsRisk?.provider || "GDELT", status: effectiveNewsRisk?.status || "UNKNOWN", checkedAt: effectiveNewsRisk?.checkedAt || null, completeness: effectiveNewsRisk?.completeness || "UNKNOWN", sources: effectiveNewsRisk?.sources || [] },
      calendar: { provider: effectiveCalendarRisk?.provider || "BIQUOTE", status: effectiveCalendarRisk?.status || "UNKNOWN", checkedAt: effectiveCalendarRisk?.checkedAt || null, completeness: effectiveCalendarRisk?.completeness || "UNKNOWN", sources: effectiveCalendarRisk?.sources || [] },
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
