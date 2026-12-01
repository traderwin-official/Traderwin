import { createClient } from "@supabase/supabase-js";
import { getServerSupabaseConfig } from "../../lib/server-supabase-config.js";
import { createForexBrokerAdapterRegistryFromEnv } from "../../lib/forex-broker-registry.js";
import {
  normalizeBrokerAccountDiscoveryRequest,
  validateDiscoveredBrokerAccounts
} from "../../lib/broker-account-discovery.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  const supabase = getServerSupabaseConfig();
  if (!supabase.ok) {
    return res.status(503).json({ error: "Broker account discovery is not configured." });
  }
  const bearer = req.headers.authorization || "";
  if (!bearer.startsWith("Bearer ") || !bearer.slice(7).trim()) {
    return res.status(401).json({ error: "Sign in is required." });
  }
  try {
    const normalized = normalizeBrokerAccountDiscoveryRequest(
      typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {})
    );
    if (!normalized.ok) return res.status(400).json({ error: normalized.reason });

    const db = createClient(supabase.url, supabase.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data: auth, error: authError } = await db.auth.getUser(bearer.slice(7).trim());
    if (authError || !auth.user) return res.status(401).json({ error: "Your login session is invalid." });

    const registry = createForexBrokerAdapterRegistryFromEnv();
    const adapter = registry.get(normalized.request.brokerCode);
    if (!adapter || typeof adapter.discoverAccounts !== "function") {
      return res.status(409).json({
        error: "This broker transport is not provisioned yet.",
        connectionVerified: false,
        liveTradingEnabled: false
      });
    }
    const discovered = await adapter.discoverAccounts({
      userId: auth.user.id,
      accountMode: normalized.request.accountMode
    });
    const checked = validateDiscoveredBrokerAccounts(discovered, normalized.request);
    if (!checked.ok) {
      console.error("Broker account discovery rejected an invalid bridge response:", {
        brokerCode: normalized.request.brokerCode,
        reason: checked.reason
      });
      return res.status(502).json({ error: "Broker returned an unverified account list." });
    }
    return res.status(200).json({
      ok: true,
      brokerCode: normalized.request.brokerCode,
      accountMode: normalized.request.accountMode,
      accounts: checked.accounts,
      connectionVerified: false,
      liveTradingEnabled: false,
      note: "Account discovery succeeded. This does not verify portfolio valuation, instrument mapping or DEMO order lifecycle, and does not enable trading."
    });
  } catch (error) {
    console.error("Broker account discovery failed:", error?.message || "Unknown error");
    return res.status(503).json({ error: "Broker account discovery is unavailable; no connection or trading state was changed." });
  }
}
