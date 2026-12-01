import { assertMt5ModeActionAllowed, assertMt5AccountBinding } from "./mt5-account-mode-policy.js";
import { verifyMt5PrepareEnvelope } from "./mt5-command-envelope.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertDatabase(db) {
  if (!db || typeof db.rpc !== "function") {
    throw new TypeError("A service-role Supabase client is required for MT5 PREPARE delivery.");
  }
}

function validateTerminal(terminal) {
  if (!terminal || !["DEMO", "REAL"].includes(terminal.accountMode) ||
      typeof terminal.accountRef !== "string" || !terminal.accountRef.trim() ||
      terminal.accountRef.length > 160 ||
      !Number.isSafeInteger(terminal.login) || terminal.login <= 0 ||
      typeof terminal.server !== "string" || !terminal.server.trim() ||
      terminal.server.length > 160 ||
      typeof terminal.terminalId !== "string" || !terminal.terminalId.trim() ||
      terminal.terminalId.length > 128) {
    throw new TypeError("A complete MT5 terminal identity is required for PREPARE delivery.");
  }
  assertMt5ModeActionAllowed(terminal.accountMode, "PREPARE");
  return terminal;
}

function validLeaseRow(row, terminal, secret, now) {
  if (!row || !UUID.test(String(row.command_id || "")) ||
      !UUID.test(String(row.lease_id || "")) ||
      typeof row.payload_digest !== "string" ||
      !/^[a-f0-9]{64}$/.test(row.payload_digest) ||
      !Number.isSafeInteger(row.delivery_attempt) || row.delivery_attempt < 1) {
    throw new Error("MT5 PREPARE delivery lease has invalid identifiers or metadata.");
  }
  const verified = verifyMt5PrepareEnvelope(row.payload, { secret, terminal, now });
  assertMt5AccountBinding(row.payload, terminal);
  if (row.command_id !== row.payload.commandId ||
      row.payload_digest !== row.payload.payloadDigest ||
      row.payload_digest !== verified.payloadDigest ||
      Date.parse(row.expires_at) !== Date.parse(row.payload.expiresAt)) {
    throw new Error("MT5 PREPARE delivery row does not match its signed envelope.");
  }
  const current = Date.parse(now);
  const leaseExpiry = Date.parse(row.lease_expires_at);
  const commandExpiry = Date.parse(row.expires_at);
  if (!Number.isFinite(current) || !Number.isFinite(leaseExpiry) ||
      leaseExpiry <= current || leaseExpiry > commandExpiry) {
    throw new Error("MT5 PREPARE delivery lease is expired or exceeds command expiry.");
  }
  return Object.freeze({
    commandId: row.command_id,
    leaseId: row.lease_id,
    payload: row.payload,
    payloadDigest: row.payload_digest,
    expiresAt: row.expires_at,
    leaseExpiresAt: row.lease_expires_at,
    deliveryAttempt: row.delivery_attempt,
    accountMode: terminal.accountMode,
    accountRef: terminal.accountRef,
    login: terminal.login,
    server: terminal.server,
    terminalId: terminal.terminalId
  });
}

/**
 * Claim signed, non-executable PREPARE envelopes for one exact terminal.
 * The database RPC is service-role-only and performs the account/login/server
 * match plus an atomic at-least-once lease claim.
 */
export async function claimMt5PrepareDeliveries({
  db, terminal, secret, leaseSeconds = 15, batchSize = 10,
  now = new Date().toISOString()
} = {}) {
  assertDatabase(db);
  validateTerminal(terminal);
  if (!Number.isSafeInteger(leaseSeconds) || leaseSeconds < 5 || leaseSeconds > 60 ||
      !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 10) {
    throw new TypeError("MT5 PREPARE delivery lease and batch limits are outside the supported range.");
  }
  const { data, error } = await db.rpc("traderwin_claim_mt5_prepare_commands", {
    p_account_mode: terminal.accountMode,
    p_account_ref: terminal.accountRef,
    p_login: terminal.login,
    p_broker_server: terminal.server,
    p_terminal_id: terminal.terminalId,
    p_lease_seconds: leaseSeconds,
    p_batch_size: batchSize
  });
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error("MT5 PREPARE delivery claim returned an invalid result.");
  return Object.freeze(data.map(row => validLeaseRow(row, terminal, secret, now)));
}

/**
 * Acknowledge terminal-local PREPARE storage only. The caller must explicitly
 * attest that it durably stored the exact signed envelope; this function does
 * not acknowledge broker submission, modification, fill or close.
 */
export async function acknowledgeMt5PrepareDelivery({
  db, terminal, secret, delivery, terminalStorageProof,
  now = new Date().toISOString()
} = {}) {
  assertDatabase(db);
  validateTerminal(terminal);
  if (!delivery || !terminalStorageProof ||
      terminalStorageProof.storedLocally !== true ||
      terminalStorageProof.executionAuthorized !== false ||
      terminalStorageProof.action !== "PREPARE") {
    throw new Error("MT5 delivery acknowledgement requires proof of terminal-local PREPARE storage only.");
  }
  const verified = verifyMt5PrepareEnvelope(delivery.payload, { secret, terminal, now });
  assertMt5AccountBinding(delivery.payload, terminal);
  if (!UUID.test(String(delivery.commandId || "")) ||
      !UUID.test(String(delivery.leaseId || "")) ||
      delivery.commandId !== delivery.payload.commandId ||
      delivery.payloadDigest !== delivery.payload.payloadDigest ||
      delivery.payloadDigest !== verified.payloadDigest ||
      delivery.accountMode !== terminal.accountMode ||
      delivery.accountRef !== terminal.accountRef ||
      delivery.login !== terminal.login ||
      delivery.server !== terminal.server ||
      delivery.terminalId !== terminal.terminalId) {
    throw new Error("MT5 delivery acknowledgement does not match the exact signed terminal command.");
  }
  const leaseExpiry = Date.parse(delivery.leaseExpiresAt);
  if (!Number.isFinite(leaseExpiry) || leaseExpiry <= Date.parse(now)) {
    throw new Error("MT5 delivery acknowledgement lease is expired.");
  }
  const { data, error } = await db.rpc("traderwin_ack_mt5_prepare_delivery", {
    p_command_id: delivery.commandId,
    p_account_mode: terminal.accountMode,
    p_account_ref: terminal.accountRef,
    p_login: terminal.login,
    p_broker_server: terminal.server,
    p_terminal_id: terminal.terminalId,
    p_lease_id: delivery.leaseId,
    p_payload_digest: delivery.payloadDigest
  });
  if (error) throw error;
  if (data !== true) throw new Error("MT5 PREPARE delivery acknowledgement was not confirmed by the database.");
  return Object.freeze({
    commandId: delivery.commandId,
    state: "ACKNOWLEDGED",
    meaning: "TERMINAL_STORED_PREPARE_ONLY",
    executionAuthorized: false
  });
}
