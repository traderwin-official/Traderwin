import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { isValidMt5Login, isValidMt5Server } from "../../lib/standalone-license-policy.js";
import { resolveMt5LicenseDatabaseConfig } from "../../lib/mt5-license-database.js";

const noStore = res => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
};
const hashKey = key => crypto.createHash("sha256").update(key).digest("hex");
const validKey = key => /^TW-(?:[A-Z0-9]{4}-){5}[A-Z0-9]{4}$/.test(key);
function safeEqual(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}
function bodyObject(body) {
  if (typeof body === "string") return JSON.parse(body);
  return body && typeof body === "object" && !Array.isArray(body) ? body : {};
}

/**
 * Support-only, compare-and-swap transfer of one active Tiger Scheme license.
 * A transfer must name the exact currently bound account, preventing a stale
 * support request from overwriting a newer binding. The EA remains unchanged.
 */
export function createAdminLicenseTransferHandler({ createClientImpl = createClient, env = process.env, now = () => Date.now() } = {}) {
  return async function handler(req, res) {
  noStore(res);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ transferred: false, error: "Method not allowed." });
  }
  const database = resolveMt5LicenseDatabaseConfig(env);
  const { TRADERWIN_LICENSE_ADMIN_TOKEN } = env;
  if (!database.ok || !TRADERWIN_LICENSE_ADMIN_TOKEN) {
    return res.status(503).json({ transferred: false, error: "Private license administration is not configured." });
  }
  if (!safeEqual(req.headers?.["x-traderwin-admin-token"], TRADERWIN_LICENSE_ADMIN_TOKEN)) {
    return res.status(401).json({ transferred: false, error: "Admin authorization failed." });
  }

  let body;
  try { body = bodyObject(req.body); }
  catch { return res.status(400).json({ transferred: false, error: "Invalid JSON body." }); }
  const key = String(body.licenseKey || "").trim().toUpperCase();
  const fromLogin = String(body.fromMt5Login || "").trim();
  const fromServer = String(body.fromMt5Server || "");
  const toLogin = String(body.toMt5Login || "").trim();
  const toServer = String(body.toMt5Server || "");
  if (!validKey(key) || !isValidMt5Login(fromLogin) || !isValidMt5Server(fromServer) ||
      !isValidMt5Login(toLogin) || !isValidMt5Server(toServer) ||
      (fromLogin === toLogin && fromServer === toServer)) {
    return res.status(400).json({ transferred: false, error: "Provide a valid license and distinct exact source and destination MT5 account identities." });
  }

  try {
    const db = createClientImpl(database.url, database.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data: license, error } = await db.from("bot_licenses")
      .select("id,product_code,status,expires_at,bound_mt5_login,bound_mt5_server")
      .eq("license_key_hash", hashKey(key)).maybeSingle();
    if (error) throw error;
    if (!license || license.status !== "ACTIVE" ||
        !["MT5_GOLD_LIFETIME", "MT5_GOLD_MONTHLY"].includes(license.product_code) ||
        (license.expires_at && (!Number.isFinite(Date.parse(license.expires_at)) || Date.parse(license.expires_at) <= now()))) {
      return res.status(403).json({ transferred: false, error: "Active Tiger Scheme license not found." });
    }
    if (license.bound_mt5_login !== fromLogin || license.bound_mt5_server !== fromServer) {
      return res.status(409).json({ transferred: false, error: "Source account does not match the license's current binding. No change was made." });
    }

    const transferredAt = new Date(now()).toISOString();
    const { data: updated, error: updateError } = await db.from("bot_licenses")
      .update({ bound_mt5_login: toLogin, bound_mt5_server: toServer,
        activated_at: transferredAt, last_verified_at: transferredAt })
      .eq("id", license.id).eq("status", "ACTIVE")
      .eq("bound_mt5_login", fromLogin).eq("bound_mt5_server", fromServer)
      .select("id").maybeSingle();
    if (updateError) throw updateError;
    if (!updated) return res.status(409).json({ transferred: false, error: "License binding changed during transfer. Refresh and verify the current account." });
    return res.status(200).json({ transferred: true, productCode: license.product_code,
      accountBound: true, message: "License transferred. Re-enter the same license key in the EA on the destination MT5 DEMO account; no EA source change or recompilation is required." });
  } catch (error) {
    console.error("Tiger Scheme license transfer failed:", error?.message || "unknown");
    return res.status(503).json({ transferred: false, error: "License transfer is temporarily unavailable." });
  }
  };
}

export default createAdminLicenseTransferHandler();
