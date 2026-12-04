import { createClient } from "@supabase/supabase-js";
import {
  createMt5TerminalCredential,
  validateMt5PairingRequest,
  validMt5AccountRef
} from "../../lib/mt5-terminal-pairing.js";

const noStore = res => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
};

function parseBody(body) {
  if (typeof body === "string") return JSON.parse(body);
  return body && typeof body === "object" && !Array.isArray(body) ? body : {};
}

export function createMt5PairingHandler({
  createClientImpl = createClient,
  env = process.env,
  now = () => new Date()
} = {}) {
  return async function handler(req, res) {
    noStore(res);
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({ error: "Method not allowed." });
    }

    const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = env;
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return res.status(503).json({ error: "MT5 pairing service is not configured." });
    }
    const authorization = req.headers.authorization || "";
    if (!authorization.startsWith("Bearer ") || !authorization.slice(7).trim()) {
      return res.status(401).json({ error: "Sign in is required." });
    }

    let body;
    try { body = parseBody(req.body); }
    catch { return res.status(400).json({ error: "Invalid JSON request." }); }

    try {
      const db = createClientImpl(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false }
      });
      const { data: auth, error: authError } = await db.auth.getUser(authorization.slice(7).trim());
      if (authError || !auth?.user?.id) {
        return res.status(401).json({ error: "Your login session is invalid." });
      }
      const userId = auth.user.id;
      const action = String(body.action || "START").trim().toUpperCase();
      const timestamp = now().toISOString();

      if (action === "REVOKE") {
        const accountRef = String(body.accountRef || "").trim();
        if (!validMt5AccountRef(accountRef)) {
          return res.status(400).json({ error: "Invalid MT5 account reference." });
        }
        const { data, error } = await db.from("mt5_terminal_bindings")
          .update({
            connection_status: "REVOKED",
            terminal_token_hash: null,
            terminal_token_created_at: null,
            terminal_token_last_used_at: null,
            last_heartbeat_at: null,
            updated_at: timestamp
          })
          .eq("account_ref", accountRef)
          .eq("user_id", userId)
          .select("account_ref")
          .maybeSingle();
        if (error) {
          return res.status(503).json({ error: "Could not revoke the MT5 terminal binding." });
        }
        if (!data) return res.status(404).json({ error: "MT5 terminal binding was not found for this account." });
        return res.status(200).json({
          ok: true,
          accountRef,
          connectionStatus: "REVOKED",
          message: "The terminal token has been revoked. Remove the old token from the MT5 EA."
        });
      }

      if (action !== "START") {
        return res.status(400).json({ error: "Unsupported MT5 pairing action." });
      }

      // Enforce the REAL lock before validation, binding lookup or mutation.
      // The validator independently accepts only DEMO as defence in depth.
      const requestedMode = String(body.accountMode || "DEMO").trim().toUpperCase();
      if (requestedMode !== "DEMO") {
        return res.status(403).json({
          error: "REAL MT5 pairing is locked. Only an explicitly approved DEMO workflow is available."
        });
      }
      let pairing;
      try { pairing = validateMt5PairingRequest(body); }
      catch (error) { return res.status(400).json({ error: error.message }); }

      const bridgeUrl = String(env.MT5_BRIDGE_PUBLIC_URL || "").trim().replace(/\/+$/, "");
      if (env.MT5_MULTI_TENANT_BRIDGE_ENABLED !== "true") {
        return res.status(503).json({ error: "Secure multi-tenant MT5 bridge is not enabled yet. No terminal pairing was created." });
      }
      if (!bridgeUrl) {
        return res.status(503).json({ error: "Secure MT5 bridge is not deployed/configured yet. No terminal pairing was created." });
      }
      if (bridgeUrl) {
        let parsed;
        try { parsed = new URL(bridgeUrl); } catch {}
        if (!parsed || parsed.protocol !== "https:" || parsed.pathname !== "/" || parsed.search || parsed.hash) {
          return res.status(503).json({ error: "MT5 bridge URL must be a configured HTTPS origin." });
        }
      }

      const { data: existing, error: lookupError } = await db.from("mt5_terminal_bindings")
        .select("account_ref,connection_status")
        .eq("user_id", userId)
        .eq("account_mode", pairing.accountMode)
        .eq("broker_login", pairing.brokerLogin)
        .eq("broker_server", pairing.brokerServer)
        .maybeSingle();
      if (lookupError) {
        return res.status(503).json({ error: "Could not check existing MT5 terminal bindings." });
      }
      if (existing && existing.connection_status !== "REVOKED") {
        return res.status(409).json({
          error: "This MT5 account is already paired or awaiting connection. Revoke its existing binding before replacing it.",
          accountRef: existing.account_ref,
          connectionStatus: existing.connection_status
        });
      }

      const credential = createMt5TerminalCredential();
      const values = {
        user_id: userId,
        account_mode: pairing.accountMode,
        broker_login: pairing.brokerLogin,
        broker_server: pairing.brokerServer,
        broker_company: pairing.brokerCompany,
        account_ref: existing?.account_ref || credential.accountRef,
        connection_status: "PENDING",
        last_heartbeat_at: null,
        terminal_token_hash: credential.terminalTokenHash,
        terminal_token_created_at: timestamp,
        terminal_token_last_used_at: null,
        updated_at: timestamp
      };

      let save;
      if (existing) {
        save = await db.from("mt5_terminal_bindings").update(values)
          .eq("account_ref", existing.account_ref)
          .eq("user_id", userId)
          .select("account_ref,account_mode,broker_login,broker_server,connection_status")
          .single();
      } else {
        save = await db.from("mt5_terminal_bindings").insert(values)
          .select("account_ref,account_mode,broker_login,broker_server,connection_status")
          .single();
      }
      if (save.error || !save.data) {
        return res.status(503).json({ error: "Could not create the secure MT5 terminal binding." });
      }

      return res.status(201).json({
        ok: true,
        accountRef: save.data.account_ref,
        accountMode: save.data.account_mode,
        brokerLogin: save.data.broker_login,
        brokerServer: save.data.broker_server,
        connectionStatus: save.data.connection_status,
        bridgeUrl: bridgeUrl || null,
        terminalToken: credential.terminalToken,
        tokenShownOnce: true,
        passwordRequired: false,
        orderSubmissionEnabled: false,
        message: bridgeUrl
          ? "Pairing created. Add this bridge URL, account reference and token to the Young Tiger MT5 EA. Never enter or share your broker password."
          : "Pairing record created. The secure MT5 bridge URL is not configured yet; do not guess a URL or install the EA until the platform provides it."
      });
    } catch (error) {
      console.error("MT5 pairing request failed:", error?.message || "unknown");
      return res.status(503).json({ error: "MT5 pairing could not be completed safely." });
    }
  };
}

export default createMt5PairingHandler();
