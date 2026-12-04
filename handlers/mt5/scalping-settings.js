import { createClient } from "@supabase/supabase-js";
import { validMt5AccountRef } from "../../lib/mt5-terminal-pairing.js";

const noStore = res => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
};
function bodyObject(body) {
  if (typeof body === "string") return JSON.parse(body);
  return body && typeof body === "object" && !Array.isArray(body) ? body : {};
}
function validLotSize(value) {
  return typeof value === "number" && Number.isFinite(value) &&
    value >= 0.00000001 && value <= 100 &&
    Number(value.toFixed(8)) === value;
}

export function createMt5ScalpingSettingsHandler({
  createClientImpl = createClient,
  env = process.env
} = {}) {
  return async function handler(req, res) {
    noStore(res);
    if (!["GET", "PUT"].includes(req.method)) {
      res.setHeader("Allow", "GET, PUT");
      return res.status(405).json({ error: "Method not allowed." });
    }
    const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = env;
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return res.status(503).json({ error: "MT5 scalping settings are not configured." });
    }
    const authorization = req.headers.authorization || "";
    if (!authorization.startsWith("Bearer ") || !authorization.slice(7).trim()) {
      return res.status(401).json({ error: "Sign in is required." });
    }
    let body = {};
    if (req.method === "PUT") {
      try { body = bodyObject(req.body); }
      catch { return res.status(400).json({ error: "Invalid JSON request." }); }
    }
    const accountRef = String(req.method === "GET" ? req.query?.accountRef || "" : body.accountRef || "").trim();
    if (!validMt5AccountRef(accountRef)) {
      return res.status(400).json({ error: "A valid paired MT5 DEMO account reference is required." });
    }
    if (req.method === "PUT" && !validLotSize(body.lotSize)) {
      return res.status(400).json({ error: "Lot size must be between 0.00000001 and 100, with no more than 8 decimal places." });
    }
    try {
      const db = createClientImpl(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false }
      });
      const { data: auth, error: authError } = await db.auth.getUser(authorization.slice(7).trim());
      if (authError || !auth?.user?.id) return res.status(401).json({ error: "Your login session is invalid." });
      const userId = auth.user.id;
      const { data: binding, error: bindingError } = await db.from("mt5_terminal_bindings")
        .select("account_ref,account_mode")
        .eq("account_ref", accountRef)
        .eq("user_id", userId)
        .eq("account_mode", "DEMO")
        .maybeSingle();
      if (bindingError) return res.status(503).json({ error: "Could not verify the paired MT5 DEMO account." });
      if (!binding) return res.status(404).json({ error: "Paired MT5 DEMO account not found." });

      if (req.method === "GET") {
        const { data, error } = await db.from("mt5_demo_scalping_settings")
          .select("account_ref,symbol,lot_size,updated_at")
          .eq("account_ref", accountRef)
          .eq("user_id", userId)
          .maybeSingle();
        if (error) return res.status(503).json({ error: "Could not load MT5 scalping settings." });
        return res.status(200).json({
          accountMode: "DEMO",
          accountRef,
          settings: data ? { symbol: data.symbol, lotSize: Number(data.lot_size), updatedAt: data.updated_at } : null,
          executionEnabled: false
        });
      }

      const { data, error } = await db.from("mt5_demo_scalping_settings")
        .upsert({
          account_ref: accountRef,
          user_id: userId,
          account_mode: "DEMO",
          symbol: "XAUUSD",
          lot_size: body.lotSize,
          updated_at: new Date().toISOString()
        }, { onConflict: "account_ref" })
        .select("account_ref,symbol,lot_size,updated_at")
        .single();
      if (error || !data) return res.status(503).json({ error: "Could not save MT5 DEMO scalping settings." });
      return res.status(200).json({
        ok: true,
        accountMode: "DEMO",
        accountRef,
        settings: { symbol: data.symbol, lotSize: Number(data.lot_size), updatedAt: data.updated_at },
        executionEnabled: false,
        message: "Lot size saved for this paired DEMO account. Saving settings does not start trading."
      });
    } catch (error) {
      console.error("MT5 scalping settings request failed:", error?.message || "unknown");
      return res.status(503).json({ error: "MT5 scalping settings could not be processed safely." });
    }
  };
}
export default createMt5ScalpingSettingsHandler();
