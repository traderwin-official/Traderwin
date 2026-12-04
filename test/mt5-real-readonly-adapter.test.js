import test from "node:test";
import assert from "node:assert/strict";
import { createMt5BridgeAdapter } from "../lib/mt5-bridge-adapter.js";

const now = Date.now();
const payload = {
  userId: "user-1",
  accountRef: "fxpro-real-account",
  accountMode: "REAL",
  connected: true,
  quoteSource: "MT5_TERMINAL",
  asOf: new Date(now).toISOString(),
  maxQuoteAgeMs: 3000,
  positions: [{
    ticket: "9988", source: "MANUAL", valuationStatus: "VERIFIED",
    unrealizedProfitUsd: 12.5, accountRef: "fxpro-real-account",
    accountMode: "REAL", symbol: "XAUUSD", direction: "BUY", volume: 0.01
  }],
  pendingOrders: [],
  emergency: {
    marketDataConnected: true,
    brokerConnected: true,
    botEnabled: false,
    killSwitchSupported: true,
    killSwitchActive: true,
    brokerHeartbeatAsOf: new Date(now).toISOString(),
    maxBrokerHeartbeatAgeMs: 5000
  }
};

function makeAdapter(responsePayload = payload) {
  return createMt5BridgeAdapter({
    baseUrl: "https://bridge.example.test",
    apiToken: "server-side-test-token-with-more-than-24-characters",
    now: () => now,
    allowDemoClose: true,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => responsePayload
    })
  });
}

test("MT5 adapter loads a broker-verified REAL account snapshot for monitoring", async () => {
  const adapter = makeAdapter();
  const snapshot = await adapter.loadSnapshot({
    userId: "user-1", broker: "MT5", accountMode: "REAL",
    accountRef: "fxpro-real-account"
  });
  assert.equal(snapshot.accountMode, "REAL");
  assert.equal(snapshot.accountRef, "fxpro-real-account");
  assert.equal(snapshot.positions[0].accountMode, "REAL");
  assert.equal(snapshot.positions[0].profitUsd, 12.5);
});

test("MT5 adapter rejects a DEMO payload when the requested account is REAL", async () => {
  const adapter = makeAdapter({ ...payload, accountMode: "DEMO" });
  await assert.rejects(() => adapter.loadSnapshot({
    userId: "user-1", broker: "MT5", accountMode: "REAL",
    accountRef: "fxpro-real-account"
  }), /identity or connection status could not be verified/);
});

test("REAL MT5 positions cannot be closed through the DEMO-only close method", async () => {
  const adapter = makeAdapter();
  await assert.rejects(() => adapter.closePosition({
    broker: "MT5", accountMode: "REAL", accountRef: "fxpro-real-account",
    brokerPositionId: "9988"
  }, { idempotencyKey: "close-real-1", reason: "test" }), /Only a validated MT5 DEMO position can be closed/);
});

test("MT5 adapter rejects account snapshots without an explicit account mode", async () => {
  const adapter = makeAdapter();
  await assert.rejects(() => adapter.loadSnapshot({
    userId: "user-1", broker: "MT5", accountRef: "fxpro-real-account"
  }), /explicit DEMO or REAL account mode/);
});
