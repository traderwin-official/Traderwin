import test from "node:test";
import assert from "node:assert/strict";
import { evaluateDerivConnectionStatus } from "../lib/deriv-connection-status.js";

const future = "2030-01-01T00:00:00.000Z";
const base = {
  demo_account_id: "VRTC123",
  token_expires_at: future,
  connected_at: "2026-11-26T00:00:00.000Z",
  accounts: [
    { account_id: "VRTC123", account_type: "demo", status: "active" },
    { account_id: "CR123", account_type: "real", status: "active" }
  ]
};

test("Deriv status is connected only for an unexpired token and matching active verified DEMO account", () => {
  const status = evaluateDerivConnectionStatus(base, Date.parse("2026-11-26T00:00:00.000Z"));
  assert.equal(status.connected, true);
  assert.equal(status.oauthConnected, true);
  assert.equal(status.connectionState, "CONNECTED");
  assert.equal(status.demoAccountVerified, true);
  assert.equal(status.demoAccountId, "VRTC123");
  assert.equal(status.realAccountAvailable, true);
  assert.equal(status.realTradingEnabled, false);
});

test("Deriv status rejects an unexpired token when selected DEMO account is absent from verified account list", () => {
  const status = evaluateDerivConnectionStatus({
    ...base,
    accounts: [{ account_id: "OTHER", account_type: "demo", status: "active" }]
  }, Date.parse("2026-11-26T00:00:00.000Z"));
  assert.equal(status.connected, false);
  assert.equal(status.connectionState, "DEMO_ACCOUNT_REQUIRES_REVERIFICATION");
  assert.equal(status.demoAccountId, null);
});

test("Deriv status rejects suspended and REAL accounts as selected DEMO accounts", () => {
  for (const account of [
    { account_id: "VRTC123", account_type: "demo", status: "suspended" },
    { account_id: "VRTC123", account_type: "real", status: "active" }
  ]) {
    const status = evaluateDerivConnectionStatus({ ...base, accounts: [account] }, Date.parse("2026-11-26T00:00:00.000Z"));
    assert.equal(status.connected, false);
    assert.equal(status.demoAccountVerified, false);
  }
});

test("Deriv status marks expired authorization disconnected and does not expose unverified account IDs", () => {
  const status = evaluateDerivConnectionStatus({
    ...base,
    token_expires_at: "2026-01-01T00:00:00.000Z"
  }, Date.parse("2026-11-26T00:00:00.000Z"));
  assert.equal(status.connected, false);
  assert.equal(status.connectionState, "AUTHORIZATION_EXPIRED");
  assert.equal(status.tokenValid, false);
  assert.equal(status.hasConnection, true);
  assert.equal(status.demoAccountId, null);
});

test("Deriv dashboard renders verified REAL-account availability without relying on raw account IDs", async () => {
  const html = await (await import("node:fs/promises")).readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /result\.realAccountAvailable/);
  assert.match(html, /result\.connectionState/);
  assert.match(html, /result\.hasConnection\?"inline-block":"none"/);
  assert.doesNotMatch(html, /result\.realAccountId/);
});

test("Deriv OAuth can remain connected for a verified REAL-only account while DEMO stays unavailable", () => {
  const status = evaluateDerivConnectionStatus({
    demo_account_id: null,
    token_expires_at: future,
    connected_at: "2026-11-26T00:00:00.000Z",
    accounts: [{ account_id: "CR123", account_type: "real", status: "active" }]
  }, Date.parse("2026-11-26T00:00:00.000Z"));
  assert.equal(status.oauthConnected, true);
  assert.equal(status.connected, false);
  assert.equal(status.demoAccountVerified, false);
  assert.equal(status.demoAccountId, null);
  assert.equal(status.realAccountAvailable, true);
  assert.equal(status.realTradingEnabled, false);
});
