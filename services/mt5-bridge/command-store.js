import { createHash, timingSafeEqual } from "node:crypto";
import { verifyMt5BrokerExecutionEvidence } from "../../lib/mt5-broker-execution-evidence.js";
import { encodeMt5ExecutionCommandRecord } from "./execution-command-protocol.js";
const VALID_COMMAND_TYPES = new Set(["START_BOT", "STOP_BOT"]);
const VALID_ACK_COMMAND_TYPES = new Set([
  "START_BOT", "STOP_BOT", "PLACE_MARKET_ORDER", "CLOSE_POSITION", "MODIFY_PROTECTION"
]);
const VALID_ACK_OUTCOMES = new Set(["RECEIVED", "APPLIED", "REJECTED", "UNKNOWN"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_RE = /^[A-Za-z0-9._:-]{16,128}$/;
const ACCOUNT_REF_RE = UUID_RE;
const validText = value => typeof value === "string" && value.trim().length > 0;

export function createMt5CommandStore({
  supabaseUrl,
  serviceRoleKey,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  botMagicNumber = 62026001,
  timeoutMs = 4000
} = {}) {
  if (!validText(supabaseUrl) || !validText(serviceRoleKey) || typeof fetchImpl !== "function" ||
      !Number.isSafeInteger(botMagicNumber) || botMagicNumber <= 0) {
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
    if (!ACCOUNT_REF_RE.test(accountRef || "")) throw new TypeError("Invalid MT5 DEMO account reference.");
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
      const validIdempotencyKey = IDEMPOTENCY_RE.test(row.idempotency_key || "");
      const validClientOrderId = row.client_order_id == null || UUID_RE.test(row.client_order_id);
      const validControlPayload = row.payload && typeof row.payload === "object" &&
        !Array.isArray(row.payload) && Object.keys(row.payload).every(key => key === "reason") &&
        (row.payload.reason === undefined || (typeof row.payload.reason === "string" &&
          row.payload.reason.length <= 80 && /^[A-Za-z0-9 _.:/-]*$/.test(row.payload.reason)));
      const validDeliveryAttempts = Number.isSafeInteger(row.delivery_attempts) &&
        row.delivery_attempts >= 1;
      if (row.account_ref !== accountRef || row.account_mode !== "DEMO" ||
          row.state !== "DELIVERED" || !VALID_COMMAND_TYPES.has(row.command_type) ||
          !validId || !validIdempotencyKey || !validClientOrderId || !validDeliveryAttempts ||
          !validControlPayload || Buffer.byteLength(JSON.stringify(row.payload)) > 8192 ||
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

  async function claimExecutionCommands(accountRef, limit = 5) {
    if (!ACCOUNT_REF_RE.test(accountRef || "")) throw new TypeError("Invalid MT5 DEMO account reference.");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10) {
      throw new TypeError("MT5 execution claim limit must be an integer between 1 and 10.");
    }
    const rows = await request("/rest/v1/rpc/mt5_claim_broker_execution_commands", {
      method: "POST",
      body: { p_account_ref: accountRef, p_limit: limit }
    });
    if (!Array.isArray(rows) || rows.length > 10) {
      throw new Error("MT5 execution claim returned an invalid result or exceeded the delivery batch limit.");
    }
    const nowMs = now();
    const seenIds = new Set();
    const seenKeys = new Set();
    return rows.map(row => {
      const command = {
        id: row.id, accountRef: row.account_ref, accountMode: row.account_mode,
        commandType: row.command_type, idempotencyKey: row.idempotency_key,
        payload: row.payload, expiresAt: row.expires_at
      };
      const expiresAt = Date.parse(command.expiresAt);
      if (command.accountRef !== accountRef || command.accountMode !== "DEMO" ||
          !["PLACE_MARKET_ORDER", "CLOSE_POSITION", "MODIFY_PROTECTION"].includes(command.commandType) ||
          !UUID_RE.test(command.id || "") || !IDEMPOTENCY_RE.test(command.idempotencyKey || "") ||
          !Number.isSafeInteger(row.delivery_attempts) || row.delivery_attempts < 1 || row.delivery_attempts > 20 ||
          row.state !== "DELIVERED" || row.payload?.magicNumber !== botMagicNumber || !Number.isFinite(expiresAt) ||
          expiresAt <= nowMs || expiresAt - nowMs > 60_000 ||
          seenIds.has(command.id) || seenKeys.has(command.idempotencyKey)) {
        throw new Error("MT5 execution claim contained an invalid, expired, duplicated or cross-account command.");
      }
      // Validate the exact v2 payload before it can be serialized to a terminal.
      encodeMt5ExecutionCommandRecord(command, { nowMs });
      seenIds.add(command.id);
      seenKeys.add(command.idempotencyKey);
      return Object.freeze(command);
    });
  }

  async function acknowledgeCommand({ accountRef, commandId, eventId, outcome, evidence = {}, brokerSnapshot } = {}) {
    let brokerEvidenceVerified = false;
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
        select: "command_type,payload"
      });
      const commandRows = await request("/rest/v1/mt5_execution_commands?" + commandParams.toString());
      if (!Array.isArray(commandRows) || commandRows.length !== 1 ||
          !VALID_ACK_COMMAND_TYPES.has(commandRows[0].command_type)) {
        // APPLIED is allowed only for supported commands with immutable DEMO
        // intent and fresh broker evidence. Unsupported command types remain
        // permanently fail-closed until their own reconciliation contract exists.
        throw new Error("MT5 APPLIED acknowledgement command type is unsupported.");
      }
      const commandType = commandRows[0].command_type;
      const immutablePayload = commandRows[0].payload;
      const confirmed = evidence.terminalStatus === "CONFIRMED";
      let valid = false;
      if (commandType === "STOP_BOT") {
        // STOP is the only currently executable control: it persists the
        // disabled desired state and proves bot-owned pending orders are gone.
        valid = confirmed && evidence.botState === "STOPPED" && evidence.pendingOrdersCancelled === true;
      } else if (["PLACE_MARKET_ORDER", "CLOSE_POSITION", "MODIFY_PROTECTION"].includes(commandType)) {
        // The terminal's acknowledgement is not independent proof. Verify its
        // claim against the immutable queue payload and a fresh, authenticated
        // broker snapshot collected by this bridge for the same DEMO account.
        if (!immutablePayload || typeof immutablePayload !== "object" ||
            Array.isArray(immutablePayload) || immutablePayload.magicNumber !== botMagicNumber ||
            !brokerSnapshot || brokerSnapshot.accountRef !== accountRef ||
            brokerSnapshot.accountMode !== "DEMO") {
          throw new TypeError("MT5 broker reconciliation requires the immutable DEMO intent and matching account snapshot.");
        }
        let intent;
        if (commandType === "PLACE_MARKET_ORDER") {
          intent = {
            symbol: immutablePayload.symbol,
            direction: immutablePayload.side,
            requestedVolume: immutablePayload.volume,
            expectedPrice: immutablePayload.expectedPrice,
            stopLoss: immutablePayload.stopLoss,
            takeProfit: immutablePayload.takeProfit
          };
        } else if (commandType === "MODIFY_PROTECTION") {
          valid = String(evidence.positionTicket || "") === String(immutablePayload.positionTicket || "") &&
            String(evidence.positionIdentifier || "") === String(immutablePayload.positionIdentifier || "") &&
            evidence.confirmedStopLoss === immutablePayload.stopLoss &&
            evidence.confirmedTakeProfit === immutablePayload.takeProfit;
        } else if (commandType === "CLOSE_POSITION") {
          valid = String(evidence.positionTicket || "") === String(immutablePayload.positionTicket || "") &&
            String(evidence.positionIdentifier || "") === String(immutablePayload.positionIdentifier || "") &&
            typeof evidence.closedVolume === "number" && evidence.closedVolume > 0 &&
            evidence.closedVolume <= immutablePayload.volume;
        }
        const payloadMatches = commandType === "PLACE_MARKET_ORDER" ||
          (commandType === "MODIFY_PROTECTION" || commandType === "CLOSE_POSITION") && valid;
        valid = payloadMatches && verifyMt5BrokerExecutionEvidence({
          accountRef,
          commandType,
          evidence,
          intent,
          snapshot: brokerSnapshot,
          botMagicNumber,
          nowMs: now()
        });
        // APPLIED means the requested mutation is complete, not merely that
        // the broker reported a partial fill/close. Partial execution remains
        // unresolved and must be reconciled by a later broker snapshot.
        if (valid && commandType === "PLACE_MARKET_ORDER") {
          valid = evidence.filledVolume === immutablePayload.volume;
        }
        if (valid && commandType === "CLOSE_POSITION") {
          valid = Math.abs(evidence.closedVolume - immutablePayload.volume) <= 1e-8;
        }
        brokerEvidenceVerified = valid;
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
        p_evidence: brokerEvidenceVerified ? { ...evidence, brokerEvidenceVerified: true } : evidence
      }
    });
    const row = Array.isArray(result) ? result[0] : result;
    if (!row || row.id !== commandId || row.account_ref !== accountRef ||
        row.account_mode !== "DEMO" || !["ACKNOWLEDGED", "APPLIED", "REJECTED", "UNKNOWN"].includes(row.state)) {
      throw new Error("MT5 command acknowledgement result failed account/state validation.");
    }
    return { id: row.id, accountRef: row.account_ref, state: row.state, eventId: row.terminal_event_id };
  }

  async function enqueueAdmittedMarketOrder({ binding, admission, idempotencyKey, expiresInSeconds = 30 } = {}) {
    if (!binding || binding.accountMode !== "DEMO" || !UUID_RE.test(binding.accountRef || "") ||
        !validText(binding.userId) || !admission || admission.admitted !== true ||
        admission.audit?.accountRef !== binding.accountRef || admission.audit?.accountMode !== "DEMO" ||
        !IDEMPOTENCY_RE.test(idempotencyKey || "") ||
        !Number.isInteger(expiresInSeconds) || expiresInSeconds < 5 || expiresInSeconds > 60) {
      throw new TypeError("A server-admitted market intent and paired DEMO binding are required.");
    }
    const payload = admission.command;
    const allowedKeys = ["expectedPrice", "magicNumber", "side", "stopLoss", "symbol", "takeProfit", "volume"];
    if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
        Object.keys(payload).sort().join("|") !== allowedKeys.join("|") ||
        !Number.isSafeInteger(payload.magicNumber) || payload.magicNumber !== botMagicNumber ||
        !validText(payload.symbol) || !["BUY", "SELL"].includes(payload.side) ||
        ![payload.volume, payload.expectedPrice, payload.stopLoss, payload.takeProfit].every(value =>
          typeof value === "number" && Number.isFinite(value) && value > 0)) {
      throw new TypeError("The admitted MT5 market intent failed the exact command contract.");
    }
    if ((payload.side === "BUY" && !(payload.stopLoss < payload.expectedPrice && payload.expectedPrice < payload.takeProfit)) ||
        (payload.side === "SELL" && !(payload.takeProfit < payload.expectedPrice && payload.expectedPrice < payload.stopLoss))) {
      throw new TypeError("The admitted MT5 market intent has invalid protective geometry.");
    }
    const expiresAt = new Date(now() + expiresInSeconds * 1000).toISOString();
    const result = await request("/rest/v1/rpc/mt5_enqueue_broker_market_order", {
      method: "POST",
      body: {
        p_account_ref: binding.accountRef,
        p_user_id: binding.userId,
        p_idempotency_key: idempotencyKey,
        p_payload: payload,
        p_expires_at: expiresAt
      }
    });
    const row = Array.isArray(result) ? result[0] : result;
    if (!row || !UUID_RE.test(row.id || "") || row.account_ref !== binding.accountRef ||
        row.user_id !== binding.userId || row.account_mode !== "DEMO" ||
        row.command_type !== "PLACE_MARKET_ORDER" ||
        row.idempotency_key !== idempotencyKey ||
        Object.keys(row.payload || {}).length !== allowedKeys.length || allowedKeys.some(key => row.payload[key] !== payload[key]) ||
        !["QUEUED", "DELIVERED", "ACKNOWLEDGED", "APPLIED", "REJECTED", "UNKNOWN", "EXPIRED", "CANCELLED"].includes(row.state)) {
      throw new Error("MT5 DEMO enqueue result failed immutable intent/account validation.");
    }
    return Object.freeze({
      id: row.id, accountRef: row.account_ref, accountMode: row.account_mode,
      commandType: row.command_type, idempotencyKey: row.idempotency_key,
      state: row.state, expiresAt: row.expires_at
    });
  }

  async function updateDemoAccountGuardState(args) {
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      throw new TypeError("MT5 DEMO guard-state RPC arguments are required.");
    }
    return request("/rest/v1/rpc/mt5_update_demo_account_guard_state", {
      method: "POST",
      body: args,
      prefer: "return=representation"
    });
  }

  return Object.freeze({
    authenticateTerminal, touchAuthenticatedBinding, verifyAndTouchBinding,
    claimCommands, claimExecutionCommands, acknowledgeCommand, enqueueAdmittedMarketOrder, updateDemoAccountGuardState
  });
}
