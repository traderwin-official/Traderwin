import test from "node:test";
import assert from "node:assert/strict";
import {
  createMt5TerminalCredential,
  hashMt5TerminalToken,
  validMt5AccountRef,
  validateMt5PairingRequest
} from "../lib/mt5-terminal-pairing.js";

test("MT5 pairing validates exact broker login, server and supported account modes", () => {
  assert.deepEqual(validateMt5PairingRequest({
    brokerLogin: "12345678",
    brokerServer: "Broker-Demo",
    brokerCompany: "Example Broker",
    accountLabel: "Primary DEMO"
  }), {
    accountMode: "DEMO",
    brokerLogin: "12345678",
    brokerServer: "Broker-Demo",
    brokerCompany: "Example Broker",
    accountLabel: "Primary DEMO"
  });
  assert.equal(validateMt5PairingRequest({
    accountMode: "real", brokerLogin: "12345678", brokerServer: "Broker-Live"
  }).accountMode, "REAL");
});

test("MT5 pairing rejects malformed broker identity and control characters", () => {
  for (const input of [
    { brokerLogin: "12", brokerServer: "Broker-Demo" },
    { brokerLogin: "12ABC678", brokerServer: "Broker-Demo" },
    { brokerLogin: "12345678", brokerServer: "X" },
    { brokerLogin: "12345678", brokerServer: "Broker\nInjected" },
    { accountMode: "PAPER", brokerLogin: "12345678", brokerServer: "Broker-Demo" },
    { brokerLogin: "12345678", brokerServer: "Broker-Demo", brokerCompany: "x".repeat(161) },
    { brokerLogin: "12345678", brokerServer: "Broker-Demo", accountLabel: "x".repeat(81) }
  ]) {
    assert.throws(() => validateMt5PairingRequest(input), /valid MT5 account mode/);
  }
});

test("MT5 pairing issues a high-entropy one-time token and stores only its SHA-256 hash", () => {
  const first = createMt5TerminalCredential();
  const second = createMt5TerminalCredential();
  assert.ok(validMt5AccountRef(first.accountRef));
  assert.ok(validMt5AccountRef(second.accountRef));
  assert.notEqual(first.accountRef, second.accountRef);
  assert.equal(first.terminalToken.length, 43);
  assert.match(first.terminalToken, /^[A-Za-z0-9_-]+$/);
  assert.match(first.terminalTokenHash, /^[0-9a-f]{64}$/);
  assert.equal(hashMt5TerminalToken(first.terminalToken), first.terminalTokenHash);
  assert.notEqual(first.terminalToken, first.terminalTokenHash);
  assert.notEqual(first.terminalToken, second.terminalToken);
});

test("MT5 terminal token hashing rejects short or malformed credentials", () => {
  assert.throws(() => hashMt5TerminalToken("short"), /Invalid MT5 terminal token/);
  assert.throws(() => hashMt5TerminalToken(""), /Invalid MT5 terminal token/);
  assert.equal(validMt5AccountRef("not-a-uuid"), false);
});
