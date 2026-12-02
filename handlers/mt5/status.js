import { createClient } from "@supabase/supabase-js";
import { validMt5AccountRef } from "../../lib/mt5-terminal-pairing.js";

const noStore = res => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
};
const validText = value => typeof value === "string" && value.trim().length > 0;
const validAccountRef = value => typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const validBrokerLogin = value => typeof value === "string" && /^[0-9]{1,32}$/.test(value);
const safeBrokerLabel = value => typeof value === "string" &&
  value.trim().length > 0 && value.length <= 128 &&
  !/[\\x00-\\x1f\\x7f]/.test(value);
const HEARTBEAT_MAX_AGE_MS = 5000;

export function createMt5StatusHandler({
  createClientImpl = createClient,
  env = process.env,
  now = () => Date.now()
} = {}) {
  return async function handler(req, res) {
    noStore(res);
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).json({ error: "Method not allowed." });
    }
    const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = env;
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return res.status(503).json({ error: "MT5 status service is not configured." });
    }
    const authorization = req.headers.authorization || "";
    if (!authorization.startsWith("Bearer ") || !authorization.slice(7).trim()) {
      return res.status(401).json({ error: "Sign in is required." });
    }
    try {
      const db = createClientImpl(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false }
      });
      const { data: auth, error: authError } = await db.auth.getUser(authorization.slice(7).trim());
      if (authError || !auth?.user?.id) {
        return res.status(401).json({ error: "Your login session is invalid." });
      }
      const { data: rows, error } = await db.from("mt5_terminal_bindings")
        .select("account_ref,account_mode,broker_login,broker_server,broker_company,connection_status,last_heartbeat_at,updated_at")
        .eq("user_id", auth.user.id)
        .eq("account_mode", "DEMO")
        .order("updated_at", { ascending: false })
        .limit(10);
      if (error || !Array.isArray(rows)) {
        return res.status(503).json({ error: "Could not load MT5 DEMO connection status." });
      }
      const observedNow = now();
      if (!Number.isFinite(observedNow)) {
        return res.status(503).json({ error: "MT5 status clock is unavailable." });
      }
      const accounts = rows.filter(row => row && validMt5AccountRef(row.account_ref) &&
        typeof row.broker_login === "string" && /^\d{3,24}$/.test(row.broker_login) &&
        typeof row.broker_server === "string" && row.broker_server.trim().length >= 2 &&
        row.broker_server.length <= 160 && !/[\r\n\0]/.test(row.broker_server)
      ).map(row => {
        const heartbeatMs = Date.parse(row.last_heartbeat_at || "");
        const heartbeatAgeMs = observedNow - heartbeatMs;
        const heartbeatFresh = Number.isFinite(heartbeatMs) &&
          heartbeatAgeMs >= 0 && heartbeatAgeMs <= HEARTBEAT_MAX_AGE_MS;
        const revoked = row.connection_status === "REVOKED";
        const connected = !revoked && row.connection_status === "CONNECTED" && heartbeatFresh;
        const connectionStatus = revoked ? "REVOKED"
          : connected ? "CONNECTED"
          : row.connection_status === "DISCONNECTED" ? "DISCONNECTED"
          : Number.isFinite(heartbeatMs) && !heartbeatFresh ? "STALE"
          : "PENDING";
        return {
          accountRef: row.account_ref,
          accountMode: "DEMO",
          brokerLogin: row.broker_login,
          brokerServer: row.broker_server,
          brokerCompany: typeof row.broker_company === "string" && row.broker_company.trim()
            ? row.broker_company.slice(0, 160) : null,
          connectionStatus,
          connected,
          lastHeartbeatAt: Number.isFinite(heartbeatMs) ? new Date(heartbeatMs).toISOString() : null,
          heartbeatAgeMs: Number.isFinite(heartbeatAgeMs) ? heartbeatAgeMs : null
        };
      });
      return res.status(200).json({
        accountMode: "DEMO",
        connected: accounts.some(account => account.connected),
        accounts,
        heartbeatMaxAgeMs: HEARTBEAT_MAX_AGE_MS,
        orderSubmissionEnabled: false
      });
    } catch (error) {
      console.error("MT5 status request failed:", error?.message || "unknown");
      return res.status(503).json({ error: "MT5 DEMO status could not be verified." });
    }
  };
}

export default createMt5StatusHandler();
