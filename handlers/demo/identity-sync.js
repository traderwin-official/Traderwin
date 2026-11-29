import { createClient } from "@supabase/supabase-js";
import { createIsolatedDemoClient, syncDemoWorkerIdentity } from "../../lib/isolated-demo-client.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }

  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(503).json({ error: "Account-mode service is not configured." });
  }
  const authorization = req.headers.authorization || "";
  if (!authorization.startsWith("Bearer ") || !authorization.slice(7).trim()) {
    return res.status(401).json({ error: "Sign in is required." });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const accountMode = String(body.accountMode || "").toUpperCase();
    const risk = Number(body.maxRiskPerTradePct);
    const daily = Number(body.maxDailyLossPct);
    if (!["DEMO", "REAL"].includes(accountMode) ||
        !Number.isFinite(risk) || risk < 0.1 || risk > 2 ||
        !Number.isFinite(daily) || daily < 0.5 || daily > 10) {
      return res.status(400).json({ error: "Provide a valid account mode and risk limits." });
    }
    if (accountMode === "REAL" && body.realRiskAcknowledged !== true) {
      return res.status(400).json({ error: "REAL mode requires explicit risk acknowledgement." });
    }

    const sourceDb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    // Require the isolated project to be reachable before changing the
    // production account mode; otherwise the worker could retain stale DEMO
    // consent while the website has already switched to REAL.
    const demoDb = createIsolatedDemoClient();
    const { data: auth, error: authError } = await sourceDb.auth.getUser(authorization.slice(7).trim());
    if (authError || !auth.user) {
      return res.status(401).json({ error: "Your login session is invalid." });
    }
    const userId = auth.user.id;
    const now = new Date().toISOString();

    if (accountMode === "REAL") {
      const { error: latchError } = await demoDb.from("demo_paper_emergency_controls").upsert({
        user_id: userId,
        broker: "DERIV",
        broker_account_ref: "DEMO:" + userId,
        entries_blocked: true,
        updated_at: now
      }, { onConflict: "user_id,broker,broker_account_ref" });
      if (latchError) {
        return res.status(503).json({ error: "Could not block isolated DEMO entries before switching account mode." });
      }
      const { error: preferenceError } = await demoDb.from("demo_scalping_preferences")
        .update({ enabled: false, paper_execution_enabled: false, updated_at: now })
        .eq("user_id", userId);
      if (preferenceError) {
        return res.status(503).json({ error: "DEMO entries are blocked, but scalping consent could not be reset. Retry the account-mode change." });
      }
    }

    const { error: saveError } = await sourceDb.from("trader_profiles").upsert({
      user_id: userId,
      account_mode: accountMode,
      real_trading_enabled: false,
      real_risk_acknowledged_at: accountMode === "REAL" ? now : null,
      max_risk_per_trade_pct: risk,
      max_daily_loss_pct: daily,
      updated_at: now
    }, { onConflict: "user_id" });
    if (saveError) {
      return res.status(503).json({ error: "Could not save your account preference." });
    }

    await syncDemoWorkerIdentity({ sourceDb, demoDb, userId, now });
    const { data: latch, error: latchReadError } = await demoDb.from("demo_paper_emergency_controls")
      .select("entries_blocked")
      .eq("user_id", userId).eq("broker", "DERIV").eq("broker_account_ref", "DEMO:" + userId)
      .maybeSingle();
    if (latchReadError) {
      return res.status(503).json({ error: "Account mode was saved, but isolated DEMO safety state could not be confirmed." });
    }

    return res.status(200).json({
      ok: true,
      accountMode,
      entriesBlocked: latch?.entries_blocked === true,
      realTradingEnabled: false,
      message: accountMode === "REAL"
        ? "REAL mode saved. Live trading remains locked. Isolated DEMO entries are blocked."
        : "DEMO mode saved. Any existing emergency stop remains active until explicitly cleared."
    });
  } catch (error) {
    console.error("Account-mode sync failed:", error?.message || "unknown");
    return res.status(503).json({ error: "Could not safely synchronize the account-mode change. No live trading was enabled." });
  }
}
