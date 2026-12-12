import { createClient } from "@supabase/supabase-js";
import { validMt5AccountRef } from "../../lib/mt5-terminal-pairing.js";

const noStore = res => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
};
const validText = value => typeof value === "string" && value.trim().length > 0;
const COMMANDS = new Set(["STOP_BOT"]);

function parseBody(body) {
  if (typeof body === "string") return JSON.parse(body);
  return body && typeof body === "object" && !Array.isArray(body) ? body : {};
}

export function createMt5ControlHandler({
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

    // Deliberately off until the EA poll/apply/ack lifecycle passes DEMO E2E.
    if (env.MT5_COMMAND_API_ENABLED !== "true") {
      return res.status(503).json({
        error: "MT5_COMMAND_API_DISABLED",
        message: "MT5 Start/Stop commands are not enabled until terminal execution acceptance tests pass."
      });
    }

    const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = env;
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return res.status(503).json({ error: "MT5 command service is not configured." });
    }
    const authorization = req.headers.authorization || "";
    if (!authorization.startsWith("Bearer ") || !authorization.slice(7).trim()) {
      return res.status(401).json({ error: "Sign in is required." });
    }

    let body;
    try { body = parseBody(req.body); }
    catch { return res.status(400).json({ error: "Invalid JSON request." }); }

    const accountRef = String(body.accountRef || "").trim();
    const commandType = String(body.commandType || "").trim().toUpperCase();
    const idempotencyKey = String(req.headers["idempotency-key"] || body.idempotencyKey || "").trim();
    if (!validMt5AccountRef(accountRef) ||
        idempotencyKey.length < 16 || idempotencyKey.length > 128 ||
        /[^A-Za-z0-9._:-]/.test(idempotencyKey)) {
      return res.status(400).json({ error: "A valid DEMO account and idempotency key are required." });
    }
    // The bridge EA deliberately has no strategy-driven entry executor yet.
    // Never queue START and let the UI imply that a non-existent bot started.
    if (commandType === "START_BOT") {
      return res.status(409).json({
        error: "MT5_START_EXECUTOR_NOT_READY",
        message: "Website Start Bot remains locked until the terminal strategy, broker order executor and DEMO reconciliation tests are complete."
      });
    }
    if (!COMMANDS.has(commandType)) {
      return res.status(400).json({ error: "Only STOP_BOT is currently supported by the website MT5 bridge." });
    }

    try {
      const db = createClientImpl(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false }
      });
      const { data: auth, error: authError } = await db.auth.getUser(authorization.slice(7).trim());
      if (authError || !auth?.user?.id) {
        return res.status(401).json({ error: "Your login session is invalid." });
      }
      const userId = auth.user.id;
      const timestamp = now();
      const nowIso = timestamp.toISOString();

      const { data: binding, error: bindingError } = await db.from("mt5_terminal_bindings")
        .select("account_ref,user_id,account_mode,connection_status,last_heartbeat_at")
        .eq("account_ref", accountRef)
        .eq("user_id", userId)
        .eq("account_mode", "DEMO")
        .maybeSingle();
      if (bindingError) return res.status(503).json({ error: "Could not verify the MT5 DEMO terminal binding." });
      if (!binding) return res.status(409).json({ error: "MT5_DEMO_TERMINAL_NOT_CONNECTED", message: "Pair the correct DEMO terminal before sending controls." });

      const { data: existing, error: existingError } = await db.from("mt5_execution_commands")
        .select("id,command_type,state,expires_at")
        .eq("account_ref", accountRef)
        .eq("idempotency_key", idempotencyKey)
        .maybeSingle();
      if (existingError) return res.status(503).json({ error: "Could not check MT5 command idempotency." });
      if (existing) {
        if (existing.command_type !== commandType) {
          return res.status(409).json({ error: "MT5_IDEMPOTENCY_KEY_CONFLICT" });
        }
        return res.status(200).json({
          ok: true, duplicate: true, commandId: existing.id,
          commandType: existing.command_type, state: existing.state,
          applied: existing.state === "APPLIED"
        });
      }

      // Idempotent retries must resolve to the original command even if the
      // terminal disconnected after the first request. Only a genuinely new
      // command requires a fresh, non-future heartbeat and CONNECTED state.
      const heartbeatMs = Date.parse(binding.last_heartbeat_at || "");
      const heartbeatAgeMs = timestamp.getTime() - heartbeatMs;
      if (binding.connection_status !== "CONNECTED" ||
          !Number.isFinite(heartbeatMs) ||
          heartbeatAgeMs < 0 || heartbeatAgeMs > 5000) {
        return res.status(409).json({
          error: "MT5_DEMO_TERMINAL_NOT_CONNECTED",
          message: "Pair the correct DEMO terminal and wait for a fresh heartbeat before sending new controls."
        });
      }

      const expiresAt = new Date(timestamp.getTime() + 30_000).toISOString();
      const { data: command, error: insertError } = await db.from("mt5_execution_commands")
        .insert({
          account_ref: accountRef,
          user_id: userId,
          account_mode: "DEMO",
          command_type: commandType,
          idempotency_key: idempotencyKey,
          payload: { requestedAt: nowIso, requestedBy: userId },
          state: "QUEUED",
          expires_at: expiresAt
        })
        .select("id,command_type,state,expires_at")
        .single();
      if (insertError || !command) {
        // A concurrent retry can win the unique (account_ref,idempotency_key)
        // insert. Re-read the winner so the client never creates a second action.
        const { data: raced, error: raceError } = await db.from("mt5_execution_commands")
          .select("id,command_type,state,expires_at")
          .eq("account_ref", accountRef)
          .eq("idempotency_key", idempotencyKey)
          .maybeSingle();
        if (!raceError && raced) {
          if (raced.command_type !== commandType) {
            return res.status(409).json({ error: "MT5_IDEMPOTENCY_KEY_CONFLICT" });
          }
          return res.status(200).json({
            ok: true, duplicate: true, commandId: raced.id,
            commandType: raced.command_type, state: raced.state,
            applied: raced.state === "APPLIED"
          });
        }
        return res.status(503).json({ error: "Could not queue the MT5 DEMO control command." });
      }
      return res.status(202).json({
        ok: true,
        commandId: command.id,
        commandType: command.command_type,
        state: command.state,
        applied: false,
        expiresAt: command.expires_at,
        message: "Command queued. This is not proof the EA applied it; wait for terminal-confirmed APPLIED status."
      });
    } catch (error) {
      console.error("MT5 control request failed:", error?.message || "unknown");
      return res.status(503).json({ error: "MT5 control command could not be created safely." });
    }
  };
}

export default createMt5ControlHandler();
