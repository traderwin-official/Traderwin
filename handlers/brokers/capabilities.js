import { createClient } from "@supabase/supabase-js";
import { getServerSupabaseConfig } from "../../lib/server-supabase-config.js";
import { createForexBrokerAdapterRegistryFromEnv } from "../../lib/forex-broker-registry.js";

const noStore = res => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
};

export default async function handler(req, res) {
  noStore(res);
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed." });
  }
  const config = getServerSupabaseConfig();
  if (!config.ok) return res.status(503).json({ error: "Broker capability service is not configured." });
  const bearer = req.headers.authorization || "";
  if (!bearer.startsWith("Bearer ") || !bearer.slice(7).trim()) {
    return res.status(401).json({ error: "Sign in is required." });
  }
  try {
    const db = createClient(config.url, config.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    const { data: auth, error } = await db.auth.getUser(bearer.slice(7).trim());
    if (error || !auth.user) return res.status(401).json({ error: "Your login session is invalid." });

    const registry = createForexBrokerAdapterRegistryFromEnv();
    const brokers = registry.list().map(brokerCode => {
      const capabilities = registry.getCapabilities(brokerCode);
      return {
        brokerCode,
        capabilities: {
          readDemo: capabilities.readDemo === true,
          readReal: capabilities.readReal === true,
          closeDemo: capabilities.closeDemo === true,
          closeReal: capabilities.closeReal === true,
          openReal: capabilities.openReal === true
        }
      };
    });
    return res.status(200).json({
      ok: true,
      accountModes: ["DEMO", "REAL"],
      brokers,
      realOrderExecutionEnabled: false,
      note: "Capabilities describe server-configured adapters only. They do not verify a member account, authorize an order, or bypass subscription, risk, confirmation and kill-switch checks."
    });
  } catch (error) {
    console.error("Broker capability lookup failed:", error?.message || "Unknown error");
    return res.status(503).json({ error: "Broker capabilities are temporarily unavailable." });
  }
}
