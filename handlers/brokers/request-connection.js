import { createClient } from "@supabase/supabase-js";
import { getServerSupabaseConfig } from "../../lib/server-supabase-config.js";
import { normalizeBrokerConnectionRequest } from "../../lib/broker-connection-request.js";

const noStore = res => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
};

const columns = "id,broker_brand,adapter_code,transport,account_mode,server_name,status,created_at";

export default async function handler(req, res) {
  noStore(res);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }

  const supabase = getServerSupabaseConfig();
  if (!supabase.ok) {
    return res.status(503).json({ error: "Broker connection requests are not configured." });
  }
  const bearer = req.headers.authorization || "";
  if (!bearer.startsWith("Bearer ") || !bearer.slice(7).trim()) {
    return res.status(401).json({ error: "Sign in is required." });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const normalized = normalizeBrokerConnectionRequest(body);
    if (!normalized.ok) {
      return res.status(400).json({ error: normalized.reason });
    }

    const db = createClient(supabase.url, supabase.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data: auth, error: authError } = await db.auth.getUser(bearer.slice(7).trim());
    if (authError || !auth.user) return res.status(401).json({ error: "Your login session is invalid." });

    const request = normalized.request;
    const values = {
      user_id: auth.user.id,
      broker_brand: request.brokerBrand,
      adapter_code: request.adapterCode,
      transport: request.transport,
      account_mode: request.accountMode,
      server_name: request.serverName,
      status: "REQUESTED",
      updated_at: new Date().toISOString()
    };
    const { data, error } = await db.from("broker_connection_requests")
      .upsert(values, {
        onConflict: "user_id,adapter_code,account_mode,server_name",
        ignoreDuplicates: true
      })
      .select(columns)
      .maybeSingle();

    if (error) {
      console.error("Broker connection request save failed:", error.message);
      return res.status(503).json({ error: "Could not save the broker setup request." });
    }

    let saved = data;
    if (!saved) {
      const { data: existing, error: lookupError } = await db.from("broker_connection_requests")
        .select(columns)
        .eq("user_id", auth.user.id)
        .eq("adapter_code", request.adapterCode)
        .eq("account_mode", request.accountMode)
        .eq("server_name", request.serverName)
        .maybeSingle();
      if (lookupError || !existing) {
        return res.status(503).json({ error: "Could not confirm the broker setup request." });
      }
      saved = existing;
    }

    return res.status(200).json({
      ok: true,
      connectionVerified: false,
      liveTradingEnabled: false,
      request: saved,
      note: "Broker setup request saved. The account is not connected or verified yet; a compatible bridge or official API must be provisioned and tested first. REAL trading remains locked."
    });
  } catch (error) {
    console.error("Broker connection request error:", error?.message || "Unknown error");
    return res.status(400).json({ error: "Could not process the broker setup request safely." });
  }
}
