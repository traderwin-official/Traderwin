import { assertMt5ModeActionAllowed } from "./mt5-account-mode-policy.js";
import { verifyMt5PrepareEnvelope } from "./mt5-command-envelope.js";

function assertDatabase(db) {
  if (!db || typeof db.rpc !== "function") {
    throw new TypeError("A service-role Supabase client is required for the MT5 preparation ledger.");
  }
}

/** Reserve a monotonic sequence for one exact MT5 account and account mode. */
export async function reserveMt5CommandSequence({ db, accountMode, accountRef } = {}) {
  assertDatabase(db);
  assertMt5ModeActionAllowed(accountMode, "PREPARE");
  if (typeof accountRef !== "string" || !accountRef.trim() || accountRef.length > 160) {
    throw new TypeError("A valid MT5 account reference is required.");
  }
  const { data, error } = await db.rpc("traderwin_reserve_mt5_command_sequence", {
    p_account_mode: accountMode,
    p_account_ref: accountRef
  });
  if (error) throw error;
  const sequence = Number(data);
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new Error("MT5 sequence reservation returned an invalid sequence.");
  }
  return sequence;
}

/**
 * Persist a verified PREPARE envelope. This function cannot claim, submit,
 * modify or close a broker order; the database records PREPARED only.
 */
export async function persistMt5PrepareEnvelope({
  db, envelope, secret, terminal, now = new Date().toISOString()
} = {}) {
  assertDatabase(db);
  verifyMt5PrepareEnvelope(envelope, { secret, terminal, now });
  assertMt5ModeActionAllowed(envelope.accountMode, "PREPARE");
  const { data, error } = await db.rpc("traderwin_prepare_mt5_command", {
    p_command_id: envelope.commandId,
    p_account_mode: envelope.accountMode,
    p_account_ref: envelope.accountRef,
    p_login: envelope.login,
    p_broker_server: envelope.server,
    p_sequence: envelope.sequence,
    p_idempotency_key: envelope.idempotencyKey,
    p_payload_digest: envelope.payloadDigest,
    p_payload_signature: envelope.signature,
    p_payload: envelope,
    p_expires_at: envelope.expiresAt
  });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || row.command_id !== envelope.commandId ||
      row.account_mode !== envelope.accountMode ||
      row.account_ref !== envelope.accountRef ||
      Number(row.login) !== envelope.login ||
      row.broker_server !== envelope.server ||
      Number(row.sequence) !== envelope.sequence ||
      row.idempotency_key !== envelope.idempotencyKey ||
      row.payload_digest !== envelope.payloadDigest ||
      row.payload_signature !== envelope.signature ||
      row.status !== "PREPARED" ||
      row.execution_authorized !== false) {
    throw new Error("MT5 ledger did not confirm the exact non-executable PREPARED envelope.");
  }
  return Object.freeze({
    commandId: row.command_id,
    accountMode: row.account_mode,
    accountRef: row.account_ref,
    sequence: Number(row.sequence),
    status: row.status,
    executionAuthorized: false,
    payloadDigest: row.payload_digest,
    expiresAt: row.expires_at
  });
}
