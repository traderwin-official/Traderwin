import { createClient } from "@supabase/supabase-js";
import {
  createRealTradingAuthorization, isActiveMembership, isFreshRealBrokerConnection,
  restoreRealTradingAuthorization
} from "../../lib/real-account-authorization.js";

const noStore = res => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
};
const validRef = value => typeof value === "string" && value.trim().length > 0 && value.trim().length <= 200;

export default async function handler(req, res) {
  noStore(res);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(503).json({ error: "REAL authorization is not configured." });
  }
  const bearer = req.headers.authorization || "";
  if (!bearer.startsWith("Bearer ") || !bearer.slice(7).trim()) {
    return res.status(401).json({ error: "Sign in is required." });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const action = String(body.action || "").toUpperCase();
    const broker = String(body.broker || "").toUpperCase();
    const accountRef = String(body.accountRef || "").trim();
    if (!["AUTHORIZE", "STATUS", "REVOKE"].includes(action) ||
        !/^[A-Z][A-Z0-9_]{1,31}$/.test(broker) || !validRef(accountRef)) {
      return res.status(400).json({ error: "Provide a valid action, broker and account reference." });
    }

    const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data: auth, error: authError } = await db.auth.getUser(bearer.slice(7).trim());
    if (authError || !auth.user) return res.status(401).json({ error: "Your login session is invalid." });
    const userId = auth.user.id;
    const scope = { userId, accountMode: "REAL", broker, accountRef };

    if (action === "STATUS") {
      const [
        { data: authorization, error: authorizationError },
        { data: subscription, error: subscriptionError },
        { data: connection, error: connectionError }
      ] = await Promise.all([
        db.from("real_trading_authorizations")
          .select("status,user_id,broker,account_ref,user_confirmed_at,connection_verified_at,authorized_at,expires_at,subscription_id")
          .match({ user_id: userId, broker, account_ref: accountRef }).maybeSingle(),
        db.from("user_subscriptions")
          .select("id,service_code,status,starts_at,ends_at")
          .eq("user_id", userId).eq("service_code", "REAL_TRADING").maybeSingle(),
        db.from("broker_connections")
          .select("provider,external_account_id,account_mode,connection_status,verified_at,last_verified_at,account_currency,capabilities")
          .eq("user_id", userId).eq("provider", broker)
          .eq("external_account_id", accountRef).eq("account_mode", "REAL").maybeSingle()
      ]);
      if (authorizationError || subscriptionError || connectionError) {
        return res.status(503).json({ error: "Could not verify current REAL authorization prerequisites." });
      }
      const now = Date.now();
      const restored = restoreRealTradingAuthorization(authorization, scope, now);
      const active = restored.ok === true &&
        isActiveMembership(subscription, now) &&
        subscription.id === authorization.subscription_id &&
        isFreshRealBrokerConnection(connection, scope, now) &&
        connection.capabilities?.liveValuationVerified === true &&
        (connection.account_currency === "USD" || connection.capabilities?.verifiedUsdValuation === true);
      return res.status(200).json({
        ok: true, authorized: active,
        expiresAt: active ? authorization.expires_at : null,
        note: active ? "Short-lived REAL account authorization is active; each live action still requires separate confirmation and risk checks."
          : "REAL trading is not currently authorized or one of its prerequisites is no longer valid."
      });
    }

    if (action === "REVOKE") {
      const { error } = await db.from("real_trading_authorizations").upsert({
        user_id: userId, broker, account_ref: accountRef, status: "REVOKED",
        revoked_at: new Date().toISOString(), updated_at: new Date().toISOString()
      }, { onConflict: "user_id,broker,account_ref" });
      if (error) return res.status(503).json({ error: "Could not revoke REAL authorization." });
      return res.status(200).json({ ok: true, authorized: false, note: "REAL authorization revoked." });
    }

    if (process.env.REAL_TRADING_AUTHORIZATION_ENABLED !== "true") {
      return res.status(403).json({ error: "REAL authorization is disabled until the live-trading release gate is approved." });
    }
    if (body.confirmLiveTrading !== true) {
      return res.status(400).json({ error: "Explicit confirmation is required before authorizing REAL trading." });
    }

    const [
      { data: profile, error: profileError },
      { data: subscription, error: subscriptionError },
      { data: connection, error: connectionError }
    ] = await Promise.all([
      db.from("trader_profiles")
        .select("account_mode,real_trading_enabled,real_risk_acknowledged_at")
        .eq("user_id", userId).maybeSingle(),
      db.from("user_subscriptions")
        .select("id,service_code,status,starts_at,ends_at")
        .eq("user_id", userId).eq("service_code", "REAL_TRADING").maybeSingle(),
      db.from("broker_connections")
        .select("provider,external_account_id,account_mode,connection_status,verified_at,last_verified_at,account_currency,capabilities")
        .eq("user_id", userId).eq("provider", broker)
        .eq("external_account_id", accountRef).eq("account_mode", "REAL").maybeSingle()
    ]);
    if (profileError || subscriptionError || connectionError) {
      return res.status(503).json({ error: "Could not verify every REAL trading prerequisite." });
    }

    const now = Date.now();
    const decision = createRealTradingAuthorization({
      profile, subscription, connection, scope,
      userConfirmed: body.confirmLiveTrading === true,
      featureEnabled: process.env.REAL_TRADING_AUTHORIZATION_ENABLED === "true",
      now
    });
    if (!decision.ok) {
      const status = decision.reason === "ACTIVE_MEMBERSHIP_REQUIRED" ? 402 : 403;
      return res.status(status).json({ error: decision.reason });
    }

    const record = decision.authorization;
    const { error: saveError } = await db.from("real_trading_authorizations").upsert({
      user_id: userId, broker, account_ref: accountRef, status: "ACTIVE",
      subscription_id: record.subscriptionId,
      user_confirmed_at: record.authorizedAt,
      connection_verified_at: record.connectionVerifiedAt,
      authorized_at: record.authorizedAt, expires_at: record.expiresAt,
      revoked_at: null, updated_at: record.authorizedAt
    }, { onConflict: "user_id,broker,account_ref" });
    if (saveError) return res.status(503).json({ error: "Could not securely record REAL authorization." });

    return res.status(200).json({
      ok: true, authorized: true, expiresAt: record.expiresAt,
      note: "REAL authorization is active for 15 minutes. This does not submit an order; each live execution still needs a separate confirmed action and final server-side risk checks."
    });
  } catch (error) {
    console.error("REAL authorization error:", error?.message || "Unknown error");
    return res.status(500).json({ error: "Could not process REAL authorization safely." });
  }
}
