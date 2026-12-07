import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { isValidMt5Login, isValidMt5Server, isLicenseBoundToMt5Account } from "../../lib/standalone-license-policy.js";
import { getGdeltNewsRiskStatus } from "../../lib/gdelt-news-risk.js";
import { getBiQuoteCalendarRiskStatus } from "../../lib/biquote-calendar-risk.js";
import { getXausGoldReference, compareGoldReference } from "../../lib/xaus-gold-reference.js";
import { canonicalMt5RiskSymbol, evaluateMt5MarketRiskGate, loadConfiguredIndependentEvidenceBundle } from "../../lib/mt5-market-risk-gate.js";
import { resolveMt5LicenseDatabaseConfig } from "../../lib/mt5-license-database.js";

const noStore = res => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
};
const hashKey = key => crypto.createHash("sha256").update(key).digest("hex");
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
  getIndependentEvidence = loadConfiguredIndependentEvidenceBundle,
  env = process.env,
  now = () => Date.now()
} = {}) {
  return async function handler(req, res) {
    noStore(res);
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ allowEntries: false, decision: "BLOCK", reason: "METHOD_NOT_ALLOWED" });
    }
    const database = resolveMt5LicenseDatabaseConfig(env);
    if (!database.ok) {
      return res.status(503).json({ allowEntries: false, decision: "BLOCK", reason: database.reason });
    }
    let body;
    try { body = bodyObject(req.body); }
    catch { return res.status(400).json({ allowEntries: false, decision: "BLOCK", reason: "INVALID_JSON" }); }

    const licenseKey = String(body.licenseKey || "").trim().toUpperCase();
    const mt5Login = String(body.mt5Login || "").trim();
    const mt5Server = String(body.mt5Server || "");
    const instrument = String(body.instrument || "").trim().toUpperCase();
    const accountMode = String(body.accountMode || "").trim().toUpperCase();
    const riskInstrument = canonicalMt5RiskSymbol(instrument);
    const bid = Number(body.bid);
    const ask = Number(body.ask);
    const direction = String(body.direction || "").trim().toUpperCase();
    const confidence = Number(body.confidence);
    const signalEpoch = Number(body.signalEpoch);
    const riskReward = Number(body.riskReward);
    const quoteAgeMs = Number(body.quoteAgeMs);
    if (!/^TW-(?:[A-Z0-9]{4}-){5}[A-Z0-9]{4}$/.test(licenseKey) ||
        !isValidMt5Login(mt5Login) || !isValidMt5Server(mt5Server) ||
        !validSymbol(instrument) || !riskInstrument || accountMode !== "DEMO" ||
        !["BUY", "SELL"].includes(direction) || !Number.isFinite(confidence) || confidence < 0 || confidence > 100 ||
        !Number.isInteger(signalEpoch) || signalEpoch <= 0 || !finitePositive(riskReward) ||
        !Number.isInteger(quoteAgeMs) || quoteAgeMs < 0 || quoteAgeMs > 5_000 ||
        !finitePositive(bid) || !finitePositive(ask) || ask < bid) {
      return res.status(400).json({ allowEntries: false, decision: "BLOCK", reason: "REQUEST_IDENTITY_OR_MARKET_INVALID" });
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
          (license.expires_at && (!Number.isFinite(Date.parse(license.expires_at)) || Date.parse(license.expires_at) <= now())) ||
          !isLicenseBoundToMt5Account(license, mt5Login, mt5Server)) {
        return res.status(403).json({ allowEntries: false, decision: "BLOCK", reason: "LICENSE_OR_ACCOUNT_BINDING_INVALID" });
      }

      const gate = await evaluateMt5MarketRiskGate({
        accountRef: null, accountMode: "DEMO", instrument, direction, confidence,
        signalAsOf: signalEpoch, bid, ask,
        quoteAsOf: new Date(now() - quoteAgeMs).toISOString(),
        riskReward, now: now(), env,
        getNewsRisk, getCalendarRisk, getGoldReference, compareGold, getIndependentEvidence
      });
      return res.status(200).json(gate);
    } catch (error) {
      console.error("Standalone market gate failed:", error?.message || "unknown");
      return res.status(503).json({ allowEntries: false, decision: "BLOCK", reason: "MARKET_GATE_UNAVAILABLE" });
    }
  };
}

export default createStandaloneMarketGateHandler();
