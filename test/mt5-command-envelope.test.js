import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  createMt5PrepareEnvelope,
  verifyMt5PrepareEnvelope,
  assertMt5CommandIdempotency
} from "../lib/mt5-command-envelope.js";

const secret = "test-only-account-scoped-secret-which-is-not-a-production-credential";
const now = "2026-11-29T19:00:00.000Z";
const base = {
  commandId: "7f7f2d2a-7d21-4a65-9f7d-2f9b9d7d0001",
  idempotencyKey: "ytfx:DEMO:mt5:0001",
  accountMode: "DEMO",
  accountRef: "mt5-demo-1",
  login: 123456,
  server: "Broker-Demo",
  sequence: 1,
  createdAt: now,
  expiresAt: "2026-11-29T19:01:00.000Z",
  payload: {
    broker: "MT5", accountMode: "DEMO", accountRef: "mt5-demo-1",
    symbol: "XAUUSD.a", side: "BUY", volume: 0.01,
    executionAuthorized: false
  },
  secret
};
const terminal = {
  accountMode: "DEMO", accountRef: "mt5-demo-1",
  login: 123456, server: "Broker-Demo"
};


test("published MQL5 HMAC-SHA256 conformance vector matches Node byte-for-byte", () => {
  const key = "YoungTiger-MT5-HMAC-Test-Secret-2026";
  const message = '{"accountMode":"DEMO","accountRef":"mt5-demo-1","action":"PREPARE","sequence":7}';
  const expected = "a0f2be2e79cbcafd4d4d0e271255831d57136d9a61b8a6bc495d6880caf5b9f9";
  const actual = createHmac("sha256", key).update(message, "utf8").digest("hex");
  assert.equal(actual, expected);

  // RFC 4231 test case 6 exercises keys longer than SHA-256's 64-byte block.
  const longKey = Buffer.alloc(131, 0xaa);
  const longMessage = "Test Using Larger Than Block-Size Key - Hash Key First";
  const longExpected = "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54";
  const longActual = createHmac("sha256", longKey).update(longMessage, "utf8").digest("hex");
  assert.equal(longActual, longExpected);
});

test("creates and verifies a signed, short-lived PREPARE envelope", () => {
  const envelope = createMt5PrepareEnvelope(base);
  assert.equal(envelope.action, "PREPARE");
  assert.equal(envelope.protocolVersion, "SHARED_MT5_V1");
  assert.equal(envelope.accountMode, "DEMO");
  assert.equal(typeof envelope.signedPayloadBase64, "string");
  const signedBytes = Buffer.from(envelope.signedPayloadBase64, "base64");
  assert.equal(signedBytes.toString("base64"), envelope.signedPayloadBase64);
  assert.equal(JSON.parse(signedBytes.toString("utf8")).payloadDigest, envelope.payloadDigest);
  assert.equal(verifyMt5PrepareEnvelope(envelope, { secret, terminal, now }).valid, true);
  assert.equal(Object.isFrozen(envelope), true);
});

test("uses the same signed envelope protocol for REAL while the policy remains locked", () => {
  const real = createMt5PrepareEnvelope({
    ...base,
    commandId: "8f8f2d2a-8d21-4a65-9f7d-2f9b9d7d0002",
    idempotencyKey: "ytfx:REAL:mt5:0001",
    accountMode: "REAL",
    accountRef: "mt5-real-1",
    login: 987654,
    server: "Broker-Live",
    payload: {
      ...base.payload, accountMode: "REAL", accountRef: "mt5-real-1"
    }
  });
  const realTerminal = {
    accountMode: "REAL", accountRef: "mt5-real-1",
    login: 987654, server: "Broker-Live"
  };
  assert.equal(verifyMt5PrepareEnvelope(real, { secret, terminal: realTerminal, now }).valid, true);
  assert.throws(() => verifyMt5PrepareEnvelope(real, {
    secret, terminal: { ...realTerminal, accountMode: "DEMO" }, now
  }), /mismatch/);
});

test("rejects account cross-routing and altered signed payloads", () => {
  const envelope = createMt5PrepareEnvelope(base);
  assert.throws(() => verifyMt5PrepareEnvelope(envelope, {
    secret, terminal: { ...terminal, login: 654321 }, now
  }), /mismatch/);
  assert.throws(() => verifyMt5PrepareEnvelope({
    ...envelope, payload: { ...envelope.payload, volume: 0.02 }
  }, { secret, terminal, now }), /signed payload bytes do not match|digest mismatch|signature is invalid/);
});

test("rejects invalid signatures, expiry, excessive TTL and executable payloads", () => {
  const envelope = createMt5PrepareEnvelope(base);
  assert.throws(() => verifyMt5PrepareEnvelope(envelope, {
    secret: "different-secret-that-is-long-enough-for-hmac", terminal, now
  }), /signature is invalid/);
  assert.throws(() => verifyMt5PrepareEnvelope({
    ...envelope, signedPayloadBase64: envelope.signedPayloadBase64.slice(0, -4) + "AAAA"
  }, { secret, terminal, now }), /signed payload bytes do not match|signature is invalid/);
  assert.throws(() => verifyMt5PrepareEnvelope({
    ...envelope, signedPayloadBase64: "not base64!"
  }, { secret, terminal, now }), /signed canonical payload bytes/);
  assert.throws(() => verifyMt5PrepareEnvelope(envelope, {
    secret, terminal, now: "2026-11-29T19:01:00.000Z"
  }), /not currently valid/);
  assert.throws(() => createMt5PrepareEnvelope({
    ...base, expiresAt: "2026-11-29T19:03:00.001Z"
  }), /no more than 120 seconds/);
  assert.throws(() => createMt5PrepareEnvelope({
    ...base, payload: { ...base.payload, executionAuthorized: true }
  }), /non-executable/);
  assert.throws(() => createMt5PrepareEnvelope({
    ...base, payload: { ...base.payload, oversizedNote: "x".repeat(25_000) }
  }), /transport limit/);
});

test("rejects unsupported actions, malformed sequences and weak account secrets", () => {
  const envelope = createMt5PrepareEnvelope(base);
  assert.throws(() => createMt5PrepareEnvelope({ ...base, secret: "short" }), /complete account-bound/);
  assert.throws(() => verifyMt5PrepareEnvelope(envelope, {
    secret: "short", terminal, now
  }), /signed MT5 preparation envelope/);
  assert.throws(() => verifyMt5PrepareEnvelope({
    ...envelope, action: "SUBMIT"
  }, { secret, terminal, now }), /Unsupported or executable/);
  assert.throws(() => createMt5PrepareEnvelope({ ...base, sequence: 0 }), /complete account-bound/);
  assert.throws(() => createMt5PrepareEnvelope({ ...base, commandId: "not-a-uuid" }), /complete account-bound/);
});

test("idempotency accepts an exact replay but rejects a changed payload digest", () => {
  const envelope = createMt5PrepareEnvelope(base);
  assert.equal(assertMt5CommandIdempotency(envelope, envelope), true);
  assert.throws(() => assertMt5CommandIdempotency(envelope, {
    ...envelope, payloadDigest: "f".repeat(64)
  }), /reused with a different command/);
  assert.throws(() => assertMt5CommandIdempotency(envelope, {
    ...envelope, signature: "a".repeat(64)
  }), /reused with a different command/);
  assert.throws(() => assertMt5CommandIdempotency(envelope, {
    ...envelope, signedPayloadBase64: "different-base64"
  }), /reused with a different command/);
});
