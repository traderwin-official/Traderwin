import { createClient } from "@supabase/supabase-js";

const noStore = res => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
};

export default async function handler(req, res) {
  noStore(res);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(503).json({ error: "Account preferences are not configured." });
  }
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ") || !header.slice(7).trim()) {
    return res.status(401).json({ error: "Sign in is required." });
  }
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const mode = String(body.accountMode || "").toUpperCase();
    const risk = Number(body.maxRiskPerTradePct);
    const daily = Number(body.maxDailyLossPct);
    if (!["DEMO", "REAL"].includes(mode) ||
        !Number.isFinite(risk) || risk < 0.1 || risk > 2 ||
        !Number.isFinite(daily) || daily < 0.5 || daily > 10) {
      return res.status(400).json({ error: "Choose DEMO or REAL and valid risk limits (0.1–2% per trade; 0.5–10% daily)." });
    }
    if (mode === "REAL" && body.acknowledgeRealRisk !== true) {
      return res.status(400).json({ error: "REAL risk acknowledgement is required." });
    }
    const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data: auth, error: authError } = await db.auth.getUser(header.slice(7).trim());
    if (authError || !auth.user) return res.status(401).json({ error: "Your login session is invalid." });
    const userId = auth.user.id;
    const { data: existing, error: readError } = await db.from("trader_profiles")
      .select("real_risk_acknowledged_at").eq("user_id", userId).maybeSingle();
    if (readError) return res.status(503).json({ error: "Could not load existing account preferences." });
    const values = {
      user_id: userId,
      account_mode: mode,
      max_risk_per_trade_pct: risk,
      max_daily_loss_pct: daily,
      real_risk_acknowledged_at: mode === "REAL"
        ? new Date().toISOString()
        : (existing?.real_risk_acknowledged_at || null)
    };
    const { error: saveError } = await db.from("trader_profiles").upsert(values, { onConflict: "user_id" });
    if (saveError) return res.status(503).json({ error: "Could not save account preferences." });
    return res.status(200).json({
      ok: true, accountMode: mode,
      note: mode === "REAL"
        ? "REAL account preference saved. Live trading remains locked until the separate broker, subscription, authorization and execution gates are passed."
        : "DEMO account preference saved. DEMO remains paper trading with virtual funds."
    });
  } catch (error) {
    console.error("Account preferences error:", error?.message || "Unknown error");
    return res.status(500).json({ error: "Could not save account preferences safely." });
  }
}
