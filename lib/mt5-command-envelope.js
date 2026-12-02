import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { assertMt5AccountBinding, assertMt5ModeActionAllowed } from "./mt5-account-mode-policy.js";

const MAX_TTL_MS = 120_000;
const DIGEST = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonical(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Command payload numbers must be finite.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (!isPlainObject(value)) throw new TypeError("Command payload must contain only JSON data.");
  return "{" + Object.keys(value).sort().map(key =>
    JSON.stringify(key) + ":" + canonical(value[key])
  ).join(",") + "}";
}

function digest(value) {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

function validText(value, max = 200) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

function validSecret(value) {
  return typeof value === "string" && Buffer.byteLength(value, "utf8") >= 32 &&
    Buffer.byteLength(value, "utf8") <= 4096;
}

/**
 * Build an authenticated PREPARE-only envelope. This is not a broker order
 * and is deliberately incapable of representing SUBMIT, MODIFY or CLOSE.
 * The caller must persist the returned immutable envelope before delivery.
 */
export function createMt5PrepareEnvelope({
  commandId, idempotencyKey, accountMode, accountRef, login, server,
  sequence, createdAt, expiresAt, payload, secret
} = {}) {
  assertMt5ModeActionAllowed(accountMode, "PREPARE");
  if (typeof commandId !== "string" || !UUID.test(commandId) || !validText(idempotencyKey, 200) ||
      !validText(accountRef, 128) || !Number.isSafeInteger(login) || login <= 0 ||
      !validText(server, 200) || !Number.isSafeInteger(sequence) || sequence < 1 ||
      !validText(createdAt, 40) || !validText(expiresAt, 40) ||
      !validSecret(secret) || !isPlainObject(payload)) {
    throw new TypeError("A complete account-bound MT5 preparation envelope is required.");
  }
  const created = Date.parse(createdAt), expires = Date.parse(expiresAt);
  if (!Number.isFinite(created) || !Number.isFinite(expires) ||
      expires <= created || expires - created > MAX_TTL_MS) {
    throw new Error("MT5 preparation envelope expiry must be future-dated and no more than 120 seconds.");
  }
  if (payload.executionAuthorized !== false || payload.broker !== "MT5" ||
      payload.accountMode !== accountMode || payload.accountRef !== accountRef) {
    throw new Error("MT5 preparation payload must be explicitly non-executable and bound to its account mode.");
  }
  const unsigned = {
    protocolVersion: "SHARED_MT5_V1",
    action: "PREPARE",
    commandId, idempotencyKey, accountMode, accountRef, login, server,
    sequence, createdAt, expiresAt, payload
  };
  const payloadDigest = digest(unsigned);
  const signed = { ...unsigned, payloadDigest };
  const canonicalSigned = canonical(signed);
  if (Buffer.byteLength(canonicalSigned, "utf8") > 24_576) {
    throw new Error("MT5 signed preparation payload exceeds the terminal transport limit.");
  }
  const signedPayloadBase64 = Buffer.from(canonicalSigned, "utf8").toString("base64");
  const signedSignature = createHmac("sha256", secret).update(canonicalSigned, "utf8").digest("hex");
  return Object.freeze({ ...signed, signature: signedSignature, signedPayloadBase64 });
}

/** Verify signature, expiry, account binding, digest and the PREPARE-only gate. */
export function verifyMt5PrepareEnvelope(envelope, {
  secret, terminal, now = new Date().toISOString()
} = {}) {
  if (!isPlainObject(envelope) || typeof envelope.commandId !== "string" || !UUID.test(envelope.commandId) || !validSecret(secret) ||
      !validText(envelope.signature, 64) || !DIGEST.test(envelope.signature) || !DIGEST.test(envelope.payloadDigest || "")) {
    throw new TypeError("A signed MT5 preparation envelope is required.");
  }
  assertMt5ModeActionAllowed(envelope.accountMode, "PREPARE");
  if (envelope.protocolVersion !== "SHARED_MT5_V1" || envelope.action !== "PREPARE") {
    throw new Error("Unsupported or executable MT5 command action.");
  }
  assertMt5AccountBinding(envelope, terminal);
  const current = Date.parse(now), created = Date.parse(envelope.createdAt);
  const expires = Date.parse(envelope.expiresAt);
  if (!Number.isFinite(current) || !Number.isFinite(created) ||
      !Number.isFinite(expires) || current < created || current >= expires ||
      expires - created > MAX_TTL_MS) {
    throw new Error("MT5 preparation envelope is not currently valid.");
  }
  const { signature: suppliedSignature, signedPayloadBase64, ...signed } = envelope;
  if (!validText(signedPayloadBase64, 32_768) || !/^[A-Za-z0-9+/]+={0,2}$/.test(signedPayloadBase64)) {
    throw new TypeError("MT5 signed canonical payload bytes are required.");
  }
  const canonicalSigned = canonical(signed);
  const suppliedBytes = Buffer.from(signedPayloadBase64, "base64");
  if (suppliedBytes.toString("base64") !== signedPayloadBase64 ||
      suppliedBytes.toString("utf8") !== canonicalSigned) {
    throw new Error("MT5 signed payload bytes do not match the canonical envelope.");
  }
  const expectedDigest = digest(Object.fromEntries(
    Object.entries(signed).filter(([key]) => key !== "payloadDigest")
  ));
  if (expectedDigest !== envelope.payloadDigest) {
    throw new Error("MT5 preparation envelope digest mismatch.");
  }
  const expectedSignature = createHmac("sha256", secret).update(suppliedBytes).digest("hex");
  const a = Buffer.from(suppliedSignature, "hex");
  const b = Buffer.from(expectedSignature, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new Error("MT5 preparation envelope signature is invalid.");
  }
  return Object.freeze({ valid: true, action: "PREPARE", accountMode: envelope.accountMode,
    accountRef: envelope.accountRef, sequence: envelope.sequence, payloadDigest: envelope.payloadDigest });
}

/** Detect duplicate command IDs/idempotency keys without permitting payload mutation. */
export function assertMt5CommandIdempotency(existing, incoming) {
  if (!existing) return true;
  if (existing.commandId !== incoming.commandId ||
      existing.idempotencyKey !== incoming.idempotencyKey ||
      existing.accountMode !== incoming.accountMode ||
      existing.accountRef !== incoming.accountRef ||
      existing.payloadDigest !== incoming.payloadDigest ||
      existing.signature !== incoming.signature ||
      existing.signedPayloadBase64 !== incoming.signedPayloadBase64) {
    throw new Error("MT5 command ID or idempotency key was reused with a different command.");
  }
  return true;
}
