import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { analyseScalping } from "../../lib/scalping-engine.js";
import { SCALPING_STRATEGY_VERSION, MT5_DEMO_SCALPING_POLICY } from "../../lib/scalping-policy.js";
import { isValidMt5Login, isValidMt5Server, isLicenseBoundToMt5Account } from "../../lib/standalone-license-policy.js";
import { getGdeltNewsRiskStatus } from "../../lib/gdelt-news-risk.js";
import { getBiQuoteCalendarRiskStatus } from "../../lib/biquote-calendar-risk.js";
import { getXausGoldReference, compareGoldReference } from "../../lib/xaus-gold-reference.js";
import { evaluateMt5MarketRiskGate, loadConfiguredIndependentEvidenceBundle } from "../../lib/mt5-market-risk-gate.js";
import { resolveMt5LicenseDatabaseConfig } from "../../lib/mt5-license-database.js";

const noStore = res => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
};
const hashKey = key => crypto.createHash("sha256").update(key).digest("hex");
const validSymbol = value => /^[A-Z0-9._-]{3,24}$/.test(String(value || ""));
const normSymbol = value => String(value || "").trim().toUpperCase().replace(/[\s/.-]/g, "");
const finitePositive = value => Number.isFinite(Number(value)) && Number(value) > 0;
const uuidFrom = value => {
  const hex = crypto.createHash("sha256").update(value).digest("hex").slice(0, 32).split("");
  hex[12] = "5";
  hex[16] = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  const s = hex.join("");
  return s.slice(0,8)+"-"+s.slice(8,12)+"-"+s.slice(12,16)+"-"+s.slice(16,20)+"-"+s.slice(20);
};
function bodyObject(body) {
  if (typeof body === "string") return JSON.parse(body);
  return body && typeof body === "object" && !Array.isArray(body) ? body : {};
}
function wait(res, reason, status=200) {
  return res.status(status).json({ schemaVersion: 1, status: "WAIT", direction: "WAIT",
    reason, executionAuthorized: false, expiresAtUnix: 0 });
}

/**
 * Canonical strategy decision endpoint for the standalone MT5 EA.
 * It evaluates terminal-supplied completed candles with the same JS engine
 * used by the website MT5 scalper. It never places or authorizes an order.
 */
export function createStandaloneScalpingDecisionHandler({
  createClientImpl = createClient,
  analyse = analyseScalping,
  getNewsRisk = getGdeltNewsRiskStatus,
  getCalendarRisk = getBiQuoteCalendarRiskStatus,
  getGoldReference = getXausGoldReference,
  compareGold = compareGoldReference,
  getIndependentEvidence = loadConfiguredIndependentEvidenceBundle,
  evaluateGate = evaluateMt5MarketRiskGate,
  env = process.env,
  now = () => Date.now()
} = {}) {
  return async function handler(req, res) {
    noStore(res);
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return wait(res, "METHOD_NOT_ALLOWED", 405);
    }
    const database = resolveMt5LicenseDatabaseConfig(env);
    if (!database.ok) {
      return wait(res, database.reason, 503);
    }
    let body;
    try { body = bodyObject(req.body); }
    catch { return wait(res, "INVALID_JSON", 400); }

    const licenseKey = String(body.licenseKey || "").trim().toUpperCase();
    const mt5Login = String(body.mt5Login || "").trim();
    const mt5Server = String(body.mt5Server || "");
    const instrument = String(body.instrument || "").trim().toUpperCase();
    const accountMode = String(body.accountMode || "").trim().toUpperCase();
    const bid = Number(body.bid), ask = Number(body.ask);
    const observedNow = now();
    // Prefer quote age measured by the MT5 broker clock. Reconstructing the
    // quote timestamp from server time avoids assuming the broker clock is UTC.
    const quoteAgeMs = Number(body.quoteAgeMs);
    const quoteAsOfRaw = body.quoteAsOfUnix ?? body.quoteAsOf;
    const quoteAsOfMs = Number.isFinite(quoteAgeMs)
      ? observedNow - quoteAgeMs
      : (typeof quoteAsOfRaw === "number"
          ? (quoteAsOfRaw > 1_000_000_000_000 ? quoteAsOfRaw : quoteAsOfRaw * 1000)
          : Date.parse(quoteAsOfRaw || ""));
    const candles = body.candles;
    const trendCandles = body.trendCandles;
    const contextCandles = body.contextCandles;

    if (!/^TW-(?:[A-Z0-9]{4}-){5}[A-Z0-9]{4}$/.test(licenseKey) ||
        !isValidMt5Login(mt5Login) || !isValidMt5Server(mt5Server) ||
        !validSymbol(instrument) || accountMode !== "DEMO" ||
        !finitePositive(bid) || !finitePositive(ask) || ask < bid ||
        !Number.isFinite(quoteAsOfMs) || quoteAsOfMs > observedNow + 1000 ||
        observedNow - quoteAsOfMs < 0 || observedNow - quoteAsOfMs > 10_000 ||
        (Number.isFinite(quoteAgeMs) && (quoteAgeMs < 0 || quoteAgeMs > 10_000)) ||
        !Array.isArray(candles) || candles.length < 35 || candles.length > 240 ||
        !Array.isArray(trendCandles) || trendCandles.length < 25 || trendCandles.length > 60 ||
        !contextCandles || typeof contextCandles !== "object" ||
        !["M15","H1","H4"].every(key => Array.isArray(contextCandles[key]) &&
          contextCandles[key].length >= 25 && contextCandles[key].length <= 60)) {
      return wait(res, "REQUEST_IDENTITY_OR_MARKET_INVALID", 400);
    }

    try {
      const db = createClientImpl(database.url, database.serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false }
      });
      const { data: license, error } = await db.from("bot_licenses")
        .select("id,product_code,status,expires_at,bound_mt5_login,bound_mt5_server")
        .eq("license_key_hash", hashKey(licenseKey))
        .maybeSingle();
      if (error) throw error;
      if (!license || license.status !== "ACTIVE" ||
          !["MT5_GOLD_LIFETIME", "MT5_GOLD_MONTHLY", "MT5_DEMO_TRIAL"].includes(license.product_code) ||
          (license.expires_at && (!Number.isFinite(Date.parse(license.expires_at)) || Date.parse(license.expires_at) <= observedNow)) ||
          !isLicenseBoundToMt5Account(license, mt5Login, mt5Server)) {
        return wait(res, "LICENSE_OR_ACCOUNT_BINDING_INVALID", 403);
      }

      // A deterministic account scope lets the shared strategy validate MT5
      // identity without exposing a database account ID to the standalone EA.
      const accountRef = uuidFrom([license.id, mt5Login, mt5Server].join("|"));
      const tick = {
        source: "MT5", broker: "MT5", accountMode: "DEMO", accountRef,
        login: mt5Login, server: mt5Server, instrument,
        bid, ask, receivedAt: new Date(observedNow).toISOString(),
        quoteAsOf: new Date(quoteAsOfMs).toISOString()
      };
      const analysis = analyse({
        instrument, candles, tick, trendCandles, contextCandles,
        now: observedNow, config: { requireLiquiditySweepContinuation: MT5_DEMO_SCALPING_POLICY.requireLiquiditySweepContinuation }
      });
      if (!analysis || !["BUY","SELL","WAIT"].includes(analysis.direction)) {
        return wait(res, "SHARED_STRATEGY_INVALID_RESPONSE");
      }
      if (analysis.direction === "WAIT") return wait(res, analysis.reason || "NO_QUALIFIED_SETUP");
      if (analysis.brokerAccountRef !== accountRef || analysis.marketDataSource !== "MT5" ||
          analysis.instrument !== normSymbol(instrument) ||
          ![analysis.entry, analysis.stopLoss, analysis.takeProfit].every(finitePositive) ||
          !Number.isFinite(analysis.riskReward) || analysis.riskReward < 1.5 || analysis.riskReward > 3) {
        return wait(res, "SHARED_STRATEGY_IDENTITY_OR_LEVELS_INVALID");
      }

      const gate = await evaluateGate({
        accountRef: null, accountMode: "DEMO", instrument,
        direction: analysis.direction, confidence: analysis.confidence,
        signalAsOf: candles.at(-1).epoch, bid, ask,
        quoteAsOf: new Date(quoteAsOfMs).toISOString(),
        riskReward: analysis.riskReward, now: observedNow, env,
        getNewsRisk, getCalendarRisk, getGoldReference, compareGold, getIndependentEvidence
      });
      const expiresAtUnix = Math.floor(observedNow / 1000) + 5;
      if (gate?.decision !== "ALLOW" || gate?.allowEntries !== true ||
          gate?.accountMode !== "DEMO" || gate?.instrument !== instrument ||
          gate?.executionAuthorized !== false ||
          gate?.marketIntelligence?.direction !== analysis.direction ||
          !Number.isSafeInteger(gate?.expiresAtUnix) || gate.expiresAtUnix < Math.floor(observedNow / 1000) ||
          gate.expiresAtUnix > Math.floor(observedNow / 1000) + 60) {
        return wait(res, gate?.reasons?.[0] || "MARKET_INTELLIGENCE_CLEARANCE_UNVERIFIED");
      }
      // Broker execution is a separate, explicit DEMO-only release switch.
      // The shared market gate never grants broker permission by itself.
      const executionAuthorized = String(env.VERCEL_ENV || "").toLowerCase() === "preview" &&
        env.MT5_DEMO_ORDER_EXECUTION_ENABLED === "true";
      return res.status(200).json({
        schemaVersion: 1, status: "DECISION", direction: analysis.direction,
        instrument, entry: analysis.entry, stopLoss: analysis.stopLoss,
        takeProfit: analysis.takeProfit, riskReward: analysis.riskReward,
        confidence: analysis.confidence, signalAsOf: analysis.signalAsOf, signalEpoch: candles.at(-1).epoch,
        reason: analysis.reason, strategyVersion: SCALPING_STRATEGY_VERSION,
        // Keep the nested policy for API consumers and mirror its bounded values
        // at the root for the standalone MT5 EA's strict response validator.
        riskPolicy: MT5_DEMO_SCALPING_POLICY,
        maxBotExposures: MT5_DEMO_SCALPING_POLICY.maxBotExposures,
        riskPerEntryPct: MT5_DEMO_SCALPING_POLICY.riskPerEntryPct,
        maxTotalOpenRiskPct: MT5_DEMO_SCALPING_POLICY.maxTotalOpenRiskPct,
        dailyLossLimitPct: MT5_DEMO_SCALPING_POLICY.dailyLossLimitPct,
        portfolioActivationUsd: MT5_DEMO_SCALPING_POLICY.portfolioActivationUsd,
        portfolioGivebackPct: MT5_DEMO_SCALPING_POLICY.portfolioGivebackPct,
        marketGateExpiresAtUnix: gate.expiresAtUnix,
        expiresAtUnix: Math.min(expiresAtUnix, gate.expiresAtUnix),
        executionAuthorized
      });
    } catch (error) {
      console.error("Standalone shared scalping decision failed:", error?.message || "unknown");
      return wait(res, "SHARED_STRATEGY_UNAVAILABLE", 503);
    }
  };
}
export default createStandaloneScalpingDecisionHandler();
