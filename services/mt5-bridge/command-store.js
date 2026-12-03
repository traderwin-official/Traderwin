import { createHash, timingSafeEqual } from "node:crypto";
const VALID_COMMAND_TYPES = new Set(["START_BOT", "STOP_BOT"]);
const VALID_ACK_OUTCOMES = new Set(["RECEIVED", "APPLIED", "REJECTED", "UNKNOWN"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const validText = value => typeof value === "string" && value.trim().length > 0;

export function createMt5CommandStore({
  supabaseUrl,
  serviceRoleKey,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  timeoutMs = 4000
} = {}) {
  if (!validText(supabaseUrl) || !validText(serviceRoleKey) || typeof fetchImpl !== "function") {
    throw new TypeError("MT5 command store requires a Supabase URL, service-role key and fetch implementation.");
  }
  const baseUrl = supabaseUrl.replace(/\/+$/, "");
  const parsed = new URL(baseUrl);
  if (parsed.protocol !== "https:" && !["localhost", "127.0.0.1", "::1"].includes(parsed.hostname)) {
    throw new TypeError("MT5 command store requires HTTPS outside local tests.");
  }

  async function request(path, { method = "GET", body, prefer } = {}) {
    const headers = {
      apikey: serviceRoleKey,
      Authorization: "Bearer " + serviceRoleKey,
      Accept: "application/json"
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (prefer) headers.Prefer = prefer;
    const response = await fetchImpl(baseUrl + path, {
      method, headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const raw = await response.text();
    let data = null;
    if (raw) {
      try { data = JSON.parse(raw); }
      catch { throw new Error("MT5 command store returned invalid JSON."); }
    }
    if (!response.ok) {
      const code = validText(data?.code) ? data.code : "SUPABASE_REQUEST_FAILED";
      throw new Error("MT5 command store request failed: " + code);
    }
    return data;
  }

  async function authenticateTerminal(accountRef, token) {
    if (!validText(accountRef) || !validText(token) || token.length < 32 || token.length > 128) {
      throw new Error("MT5_TERMINAL_AUTH_INVALID");
    }
    const params = new URLSearchParams({
      account_ref: "eq." + accountRef,
      select: "account_ref,user_id,account_mode,broker_login,broker_server,broker_company,connection_status,terminal_token_hash"
    });
    const rows = await request("/rest/v1/mt5_terminal_bindings?" + params.toString());
    if (!Array.isArray(rows) || rows.length !== 1) throw new Error("MT5_TERMINAL_BINDING_NOT_FOUND");
    const binding = rows[0];
    if (binding.connection_status === "REVOKED" || !/^[0-9a-f]{64}$/.test(binding.terminal_token_hash || "")) {
      throw new Error("MT5_TERMINAL_BINDING_REVOKED");
    }
    const suppliedHash = createHash("sha256").update(token, "utf8").digest();
    const storedHash = Buffer.from(binding.terminal_token_hash, "hex");
    if (suppliedHash.length !== storedHash.length || !timingSafeEqual(suppliedHash, storedHash)) {
      throw new Error("MT5_TERMINAL_AUTH_INVALID");
    }
    return Object.freeze({
      accountRef: binding.account_ref,
      userId: binding.user_id,
      accountMode: binding.account_mode,
      brokerLogin: String(binding.broker_login),
      brokerServer: binding.broker_server,
      brokerCompany: binding.broker_company || null,
      connectionStatus: binding.connection_status,
      terminalTokenHash: binding.terminal_token_hash
    });
  }

  async function touchAuthenticatedBinding(binding, heartbeat) {
    if (!binding || heartbeat.accountRef !== binding.accountRef ||
        heartbeat.accountMode !== binding.accountMode ||
        String(heartbeat.login) !== binding.brokerLogin ||
        heartbeat.server !== binding.brokerServer ||
        (binding.brokerCompany && String(heartbeat.company || "").trim().toLowerCase() !== binding.brokerCompany.trim().toLowerCase())) {
      throw new Error("MT5_TERMINAL_BINDING_IDENTITY_MISMATCH");
    }
    const patchParams = new URLSearchParams({
      account_ref: "eq." + binding.accountRef,
      account_mode: "eq." + binding.accountMode,
      broker_login: "eq." + binding.brokerLogin,
      broker_server: "eq." + binding.brokerServer,
      terminal_token_hash: "eq." + binding.terminalTokenHash,
      connection_status: "not.eq.REVOKED"
    });
    const updated = await request("/rest/v1/mt5_terminal_bindings?" + patchParams.toString(), {
      method: "PATCH",
      prefer: "return=representation",
      body: {
        connection_status: heartbeat.terminalConnected === true && heartbeat.brokerConnected === true
          ? "CONNECTED" : "DISCONNECTED",
        last_heartbeat_at: heartbeat.timestamp,
        terminal_token_last_used_at: new Date(now()).toISOString(),
        updated_at: new Date(now()).toISOString()
      }
    });
    if (!Array.isArray(updated) || updated.length !== 1 ||
        updated[0].account_ref !== binding.accountRef ||
        updated[0].account_mode !== binding.accountMode) {
      throw new Error("MT5_TERMINAL_BINDING_UPDATE_FAILED");
    }
    return { accountRef: binding.accountRef, accountMode: binding.accountMode };
  }

  async function verifyAndTouchBinding(heartbeat) {
    const params = new URLSearchParams({
      account_ref: "eq." + heartbeat.accountRef,
      select: "account_ref,user_id,account_mode,broker_login,broker_server,broker_company,connection_status"
    });
    const rows = await request("/rest/v1/mt5_terminal_bindings?" + params.toString());
    if (!Array.isArray(rows) || rows.length !== 1) {
      throw new Error("MT5_TERMINAL_BINDING_NOT_FOUND");
    }
    const binding = rows[0];
    if (binding.connection_status === "REVOKED") {
      throw new Error("MT5_TERMINAL_BINDING_REVOKED");
    }
    if (binding.account_ref !== heartbeat.accountRef ||
        binding.account_mode !== heartbeat.accountMode ||
        String(binding.broker_login) !== String(heartbeat.login) ||
        binding.broker_server !== heartbeat.server ||
        (validText(binding.broker_company) &&
          binding.broker_company.trim().toLowerCase() !== String(heartbeat.company || "").trim().toLowerCase())) {
      throw new Error("MT5_TERMINAL_BINDING_IDENTITY_MISMATCH");
    }
    const patchParams = new URLSearchParams({
      account_ref: "eq." + heartbeat.accountRef,
      account_mode: "eq." + heartbeat.accountMode,
      broker_login: "eq." + heartbeat.login,
      broker_server: "eq." + heartbeat.server,
      connection_status: "not.eq.REVOKED"
    });
    const updated = await request("/rest/v1/mt5_terminal_bindings?" + patchParams.toString(), {
      method: "PATCH",
      prefer: "return=representation",
      body: {
        connection_status: heartbeat.terminalConnected === true && heartbeat.brokerConnected === true
          ? "CONNECTED" : "DISCONNECTED",
        last_heartbeat_at: heartbeat.timestamp,
        updated_at: new Date(now()).toISOString()
      }
    });
    if (!Array.isArray(updated) || updated.length !== 1 ||
        updated[0].account_ref !== heartbeat.accountRef ||
        updated[0].account_mode !== heartbeat.accountMode) {
      throw new Error("MT5_TERMINAL_BINDING_UPDATE_FAILED");
    }
    return { accountRef: binding.account_ref, accountMode: binding.account_mode };
  }

  async function claimCommands(accountRef, limit = 5) {
    if (!validText(accountRef)) throw new TypeError("Invalid MT5 account reference.");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10) {
      throw new TypeError("MT5 command claim limit must be an integer between 1 and 10.");
    }
    const rows = await request("/rest/v1/rpc/mt5_claim_execution_commands", {
      method: "POST",
      body: { p_account_ref: accountRef, p_limit: limit }
    });
    if (!Array.isArray(rows) || rows.length > 10) {
      throw new Error("MT5 command claim returned an invalid result or exceeded the delivery batch limit.");
    }
    const nowMs = now();
    const seenIds = new Set();
    const seenIdempotencyKeys = new Set();
    return rows.map(row => {
      const expiresAt = Date.parse(row.expires_at);
      const validId = UUID_RE.test(row.id || "");
      const validIdempotencyKey = validText(row.idempotency_key) &&
        row.idempotency_key.length <= 128;
      const validDeliveryAttempts = Number.isSafeInteger(row.delivery_attempts) &&
        row.delivery_attempts >= 1;
      if (row.account_ref !== accountRef || row.account_mode !== "DEMO" ||
          row.state !== "DELIVERED" || !VALID_COMMAND_TYPES.has(row.command_type) ||
          !validId || !validIdempotencyKey || !validDeliveryAttempts ||
          !row.payload || typeof row.payload !== "object" || Array.isArray(row.payload) ||
          Buffer.byteLength(JSON.stringify(row.payload)) > 8192 ||
          !Number.isFinite(expiresAt) || expiresAt <= nowMs ||
          expiresAt - nowMs > 60_000 ||
          seenIds.has(row.id) || seenIdempotencyKeys.has(row.idempotency_key)) {
        throw new Error("MT5 command claim contained an invalid, expired, duplicated or cross-account command.");
      }
      seenIds.add(row.id);
      seenIdempotencyKeys.add(row.idempotency_key);
      return {
        id: row.id,
        accountRef: row.account_ref,
        accountMode: row.account_mode,
        commandType: row.command_type,
        clientOrderId: row.client_order_id || null,
        idempotencyKey: row.idempotency_key,
        payload: row.payload,
        state: row.state,
        expiresAt: row.expires_at,
        deliveryAttempts: row.delivery_attempts
      };
    });
  }

  async function acknowledgeCommand({ accountRef, commandId, eventId, outcome, evidence = {}, commandType } = {}) {
    if (!validText(accountRef) || !UUID_RE.test(commandId || "") ||
        !validText(eventId) || eventId.length < 16 || eventId.length > 128 ||
        !VALID_ACK_OUTCOMES.has(outcome) || !evidence || typeof evidence !== "object" ||
        Array.isArray(evidence) || Buffer.byteLength(JSON.stringify(evidence)) > 8192) {
      throw new TypeError("Invalid MT5 terminal acknowledgement.");
    }
    if (outcome === "APPLIED") {
      // Resolve the command type from the private durable ledger, never from
      // terminal-supplied acknowledgement fields.
      const commandParams = new URLSearchParams({
        id: "eq." + commandId,
        account_ref: "eq." + accountRef,
        account_mode: "eq.DEMO",
        select: "command_type"
      });
      const commandRows = await request("/rest/v1/mt5_execution_commands?" + commandParams.toString());
      if (!Array.isArray(commandRows) || commandRows.length !== 1 ||
          !VALID_COMMAND_TYPES.has(commandRows[0].command_type) &&
          !["PLACE_MARKET_ORDER", "MODIFY_PROTECTION", "CLOSE_POSITION"].includes(commandRows[0].command_type)) {
        throw new Error("MT5 command type could not be verified against the DEMO command ledger.");
      }
      commandType = commandRows[0].command_type;
      const confirmed = evidence.terminalStatus === "CONFIRMED";
      const brokerConfirmed = evidence.brokerConfirmed === true;
      const positive = value => typeof value === "number" && Number.isFinite(value) && value > 0;
      const nonNegative = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
      let valid = false;
      if (commandType === "START_BOT") {
        valid = confirmed && evidence.botState === "RUNNING";
      } else if (commandType === "STOP_BOT") {
        valid = confirmed && evidence.botState === "STOPPED";
      } else if (commandType === "PLACE_MARKET_ORDER") {
        valid = confirmed && brokerConfirmed &&
          validText(evidence.brokerOrderId) &&
          positive(evidence.filledVolume) && positive(evidence.averageFillPrice);
      } else if (commandType === "MODIFY_PROTECTION") {
        valid = confirmed && brokerConfirmed &&
          validText(evidence.positionTicket) &&
          positive(evidence.confirmedStopLoss) && nonNegative(evidence.confirmedTakeProfit);
      } else if (commandType === "CLOSE_POSITION") {
        valid = confirmed && brokerConfirmed &&
          validText(evidence.positionTicket) &&
          positive(evidence.closedVolume) && nonNegative(evidence.remainingVolume);
      }
      if (!valid) {
        throw new TypeError("APPLIED MT5 acknowledgement requires command-specific terminal and broker evidence.");
      }
    }
    const result = await request("/rest/v1/rpc/mt5_ack_execution_command", {
      method: "POST",
      body: {
        p_account_ref: accountRef,
        p_command_id: commandId,
        p_event_id: eventId,
        p_outcome: outcome,
        p_evidence: evidence
      }
    });
    const row = Array.isArray(result) ? result[0] : result;
    if (!row || row.id !== commandId || row.account_ref !== accountRef ||
        row.account_mode !== "DEMO" || !["ACKNOWLEDGED", "APPLIED", "REJECTED", "UNKNOWN"].includes(row.state)) {
      throw new Error("MT5 command acknowledgement result failed account/state validation.");
    }
    return { id: row.id, accountRef: row.account_ref, state: row.state, eventId: row.terminal_event_id };
  }

  return Object.freeze({ authenticateTerminal, touchAuthenticatedBinding, verifyAndTouchBinding, claimCommands, acknowledgeCommand });
}
