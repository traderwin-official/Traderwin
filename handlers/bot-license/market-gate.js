import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { isValidMt5Login, isValidMt5Server, isLicenseBoundToMt5Account } from "../../lib/standalone-license-policy.js";
import { getGdeltNewsRiskStatus } from "../../lib/gdelt-news-risk.js";
import { getBiQuoteCalendarRiskStatus } from "../../lib/biquote-calendar-risk.js";
import { getXausGoldReference, compareGoldReference } from "../../lib/xaus-gold-reference.js";
import { attestMarketEvidence, evaluateMarketConfluence } from "../../lib/market-intelligence.js";

const noStore = res => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
};
const hashKey = key => crypto.createHash("sha256").update(key).digest("hex");
const SUPPORTED_MARKET_SYMBOLS = ["XAUUSD", "XAGUSD", "EURUSD", "GBPUSD", "USDJPY", "USDCHF", "USDCAD", "AUDUSD", "NZDUSD", "BTCUSD", "ETHUSD"];
function canonicalMarketSymbol(value) {
  const compact = String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return SUPPORTED_MARKET_SYMBOLS.find(symbol => compact.startsWith(symbol) && compact.length - symbol.length <= 8) || null;
}
const validSymbol = value => /^[A-Z0-9._-]{3,24}$/.test(String(value || ""));
const finitePositive = value => Number.isFinite(Number(value)) && Number(value) > 0;

function bodyObject(body) {
  if (typeof body === "string") return JSON.parse(body);
  return body && typeof body === "object" && !Array.isArray(body) ? body : {};
}

export function createStandaloneMarketGateHandler({
  createClientImpl = createClient,
  getNewsRisk = getGdeltNewsRiskStatus,
  getCalendarRisk = getBiQuoteCalendarRiskStatus,
  getGoldReference = getXausGoldReference,
  compareGold = compareGoldReference,
  getIndependentEvidence = async () => [],
  env = process.env,
  now = () => Date.now()
} = {}) {
  return async function handler(req, res) {
    noStore(res);
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ allowEntries: false, decision: "BLOCK", reason: "METHOD_NOT_ALLOWED" });
    }
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
      return res.status(503).json({ allowEntries: false, decision: "BLOCK", reason: "LICENSE_SERVICE_UNAVAILABLE" });
    }
    let body;
    try { body = bodyObject(req.body); }
    catch { return res.status(400).json({ allowEntries: false, decision: "BLOCK", reason: "INVALID_JSON" }); }

    const licenseKey = String(body.licenseKey || "").trim().toUpperCase();
    const mt5Login = String(body.mt5Login || "").trim();
    const mt5Server = String(body.mt5Server || "");
    const instrument = String(body.instrument || "").trim().toUpperCase();
    const accountMode = String(body.accountMode || "").trim().toUpperCase();
    const riskInstrument = canonicalMarketSymbol(instrument);
    const bid = Number(body.bid);
    const ask = Number(body.ask);
    const direction = String(body.direction || "").trim().toUpperCase();
    const confidence = Number(body.confidence);
    const signalEpoch = Number(body.signalEpoch);
    const riskReward = Number(body.riskReward);
    if (!/^TW-(?:[A-Z0-9]{4}-){5}[A-Z0-9]{4}$/.test(licenseKey) ||
        !isValidMt5Login(mt5Login) || !isValidMt5Server(mt5Server) ||
        !validSymbol(instrument) || !riskInstrument || accountMode !== "DEMO" ||
        !["BUY", "SELL"].includes(direction) || !Number.isFinite(confidence) || confidence < 0 || confidence > 100 ||
        !Number.isInteger(signalEpoch) || signalEpoch <= 0 || !finitePositive(riskReward) ||
        !finitePositive(bid) || !finitePositive(ask) || ask < bid) {
      return res.status(400).json({ allowEntries: false, decision: "BLOCK", reason: "REQUEST_IDENTITY_OR_MARKET_INVALID" });
    }

    try {
      const db = createClientImpl(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false }
      });
      const { data: license, error } = await db.from("bot_licenses")
        .select("id,product_code,status,expires_at,bound_mt5_login,bound_mt5_server")
        .eq("license_key_hash", hashKey(licenseKey))
        .maybeSingle();
      if (error) throw error;
      if (!license || license.status !== "ACTIVE" ||
          !["MT5_GOLD_LIFETIME", "MT5_GOLD_MONTHLY"].includes(license.product_code) ||
          (license.expires_at && (!Number.isFinite(Date.parse(license.expires_at)) || Date.parse(license.expires_at) <= now())) ||
          !isLicenseBoundToMt5Account(license, mt5Login, mt5Server)) {
        return res.status(403).json({ allowEntries: false, decision: "BLOCK", reason: "LICENSE_OR_ACCOUNT_BINDING_INVALID" });
      }

      const checkedAtMs = now();
      const checkedAt = new Date(checkedAtMs).toISOString();
      const [newsRisk, calendarRisk, goldReference] = await Promise.all([
        getNewsRisk({ instrument: riskInstrument, now: checkedAtMs }),
        getCalendarRisk({ instrument: riskInstrument, now: checkedAtMs }),
        riskInstrument === "XAUUSD" ? getGoldReference({ now: checkedAtMs }) : Promise.resolve(null)
      ]);
      const goldComparison = riskInstrument === "XAUUSD"
        ? compareGold({ brokerMid: (bid + ask) / 2, reference: goldReference })
        : null;

      // UNKNOWN is never CLEAR. Both upstream providers currently intentionally
      // return UNKNOWN when they cannot prove source completeness.
      const newsClear = newsRisk?.status === "CLEAR";
      const calendarClear = calendarRisk?.status === "CLEAR";
      const goldPass = riskInstrument !== "XAUUSD" || goldComparison?.status === "PASS";
      const newsCheckedAt = Date.parse(newsRisk?.checkedAt || "");
      const calendarCheckedAt = Date.parse(calendarRisk?.checkedAt || "");
      const sourceFresh = Number.isFinite(newsCheckedAt) && newsCheckedAt <= checkedAtMs &&
        checkedAtMs - newsCheckedAt <= 15 * 60_000 &&
        Number.isFinite(calendarCheckedAt) && calendarCheckedAt <= checkedAtMs &&
        checkedAtMs - calendarCheckedAt <= 60_000;
      const signalAsOf = signalEpoch * 1000;
      const signalAgeMs = checkedAtMs - signalAsOf;
      if (!Number.isFinite(signalAgeMs) || signalAgeMs < 0 || signalAgeMs > 300_000) {
        return res.status(200).json({ instrument, allowEntries: false, decision: "BLOCK",
          reasons: ["STALE_OR_FUTURE_TERMINAL_SIGNAL"], executionAuthorized: false });
      }
      const spreadMid = (bid + ask) / 2;
      const spreadBps = spreadMid > 0 ? ((ask - bid) / spreadMid) * 10000 : null;
      const configuredMaxSpreadBps = Number(env.SCALPING_MAX_SPREAD_BPS);
      const terminalEvidence = ["technical", "multi_timeframe", "price_action", "liquidity"].map(category =>
        attestMarketEvidence({
          category,
          direction,
          source: "MT5_TERMINAL",
          confidence,
          instrument: riskInstrument,
          ...(category === "multi_timeframe" ? { timeframes: ["M5", "M15", "H1", "H4"] } : { timeframe: "M5" }),
          asOf: new Date(signalAsOf).toISOString(),
          detail: "License-bound MT5 DEMO terminal candidate; not independent external corroboration"
        })
      );
      const independentEvidence = await getIndependentEvidence({ instrument: riskInstrument, now: checkedAtMs });
      const sharedGate = evaluateMarketConfluence({
        instrument: riskInstrument,
        timeframe: "M5",
        evidence: [...terminalEvidence, ...(Array.isArray(independentEvidence) ? independentEvidence : [])],
        market: { tradable: true, quoteFresh: true, candleClosed: true },
        risk: {
          spreadBps,
          maxSpreadBps: Number.isFinite(configuredMaxSpreadBps) && configuredMaxSpreadBps > 0 ? configuredMaxSpreadBps : null,
          riskReward,
          minimumRiskReward: 1.5,
          entryTriggerConfirmed: true,
          newsStatus: newsClear && calendarClear ? "CLEAR" : "UNKNOWN",
          highImpactNewsWindow: newsRisk?.status === "BLACKOUT" || calendarRisk?.status === "BLACKOUT",
          independentReferenceRequired: riskInstrument === "XAUUSD",
          independentReferenceStatus: riskInstrument === "XAUUSD" ? (goldComparison?.status || "UNKNOWN") : "NOT_APPLICABLE"
        },
        now: checkedAtMs,
        maxAgeMs: 300_000
      });
      const allowEntries = newsClear && calendarClear && goldPass && sourceFresh && sharedGate.decision === "SIGNAL_READY_FOR_RISK_GATE" && sharedGate.direction === direction;
      const reasons = [...(sharedGate.reasons || [])];
      if (!newsClear) reasons.push(newsRisk?.status === "BLACKOUT" ? "ADVERSE_NEWS_BLACKOUT" : "NEWS_CLEARANCE_UNVERIFIED");
      if (!calendarClear) reasons.push(calendarRisk?.status === "BLACKOUT" ? "ECONOMIC_CALENDAR_BLACKOUT" : "CALENDAR_CLEARANCE_UNVERIFIED");
      if (!goldPass) reasons.push(goldComparison?.status === "BLOCK" ? "INDEPENDENT_GOLD_REFERENCE_DIVERGENCE" : "INDEPENDENT_GOLD_REFERENCE_UNVERIFIED");
      if (!sourceFresh) reasons.push("SOURCE_TIMESTAMP_STALE_OR_MISSING");

      return res.status(200).json({
        schemaVersion: 1,
        instrument,
        riskInstrument,
        accountMode: "DEMO",
        decision: allowEntries ? "ALLOW" : "BLOCK",
        allowEntries,
        checkedAt,
        expiresAtUnix: Math.floor(checkedAtMs / 1000) + 30,
        sources: {
          news: { provider: newsRisk?.provider || "GDELT", status: newsRisk?.status || "UNKNOWN", checkedAt: newsRisk?.checkedAt || null },
          calendar: { provider: calendarRisk?.provider || "BIQUOTE", status: calendarRisk?.status || "UNKNOWN", checkedAt: calendarRisk?.checkedAt || null },
          independentGold: riskInstrument === "XAUUSD"
            ? { provider: goldReference?.provider || "XAUS", status: goldComparison?.status || "UNKNOWN",
                asOf: goldReference?.asOf || null, deviationBps: goldComparison?.deviationBps ?? null }
            : { status: "NOT_APPLICABLE" }
        },
        spreadBps,
        marketIntelligence: { decision: sharedGate.decision, direction: sharedGate.direction, confidence: sharedGate.confidence, categories: sharedGate.categories, independentSources: sharedGate.independentSources, reasons: sharedGate.reasons },
        reasons: [...new Set(reasons)],
        executionAuthorized: false,
        message: allowEntries
          ? "Shared market-intelligence quality gate passed. This response is not broker authorization."
          : "Entry blocked: shared evidence breadth, independent provider count, news/calendar clearance, spread, risk/reward or reference checks are incomplete. UNKNOWN is not CLEAR."
      });
    } catch (error) {
      console.error("Standalone market gate failed:", error?.message || "unknown");
      return res.status(503).json({ allowEntries: false, decision: "BLOCK", reason: "MARKET_GATE_UNAVAILABLE" });
    }
  };
}

export default createStandaloneMarketGateHandler();
