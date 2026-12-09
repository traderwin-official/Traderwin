import test from "node:test";
import assert from "node:assert/strict";
import { createMt4BridgeAdapter } from "../lib/mt4-bridge-adapter.js";
import { createMt5BridgeAdapter } from "../lib/mt5-bridge-adapter.js";
import { createBrokerGatewayAdapter } from "../lib/broker-gateway-adapter.js";

const now = 1_000_000;
const mt4Scope = { userId: "user-1", broker: "FXPRO_MT4", accountRef: "demo-42", accountMode: "DEMO" };
const mt5Scope = { userId: "user-1", broker: "MT5", accountRef: "acct-7", accountMode: "DEMO" };
const risk = scope => ({
  verified: true, ...scope,
  dailyDrawdownPct: 1, overallDrawdownPct: 2, openRiskPct: 0.5,
  openPositions: 1, asOf: new Date(now).toISOString(), maxAgeMs: 3000
});
const mt4Payload = {
  userId: "user-1", broker: "FXPRO_MT4", accountRef: "demo-42", accountMode: "DEMO", connected: true,
  quoteSource: "MT4_TERMINAL", asOf: new Date(now).toISOString(), maxQuoteAgeMs: 3000,
  emergency: {
    marketDataConnected: true, brokerConnected: true, killSwitchActive: false,
    brokerHeartbeatAsOf: new Date(now).toISOString()
  },
  positions: [{
    ticket: 5678, broker: "FXPRO_MT4", accountRef: "demo-42", accountMode: "DEMO",
    source: "BOT", symbol: "XAUUSD", direction: "SELL", volume: 0.02,
    unrealizedProfitUsd: 3.25, valuationStatus: "VERIFIED"
  }]
};
const mt5Payload = {
  userId: "user-1", broker: "MT5", accountRef: "acct-7", accountMode: "DEMO", connected: true,
  quoteSource: "MT5_TERMINAL", asOf: new Date(now).toISOString(), maxQuoteAgeMs: 3000,
  emergency: {
    marketDataConnected: true, brokerConnected: true, botEnabled: true, killSwitchActive: false,
    brokerHeartbeatAsOf: new Date(now).toISOString(), maxBrokerHeartbeatAgeMs: 5000
  },
  pendingOrders: [],
  balance: 10000, equity: 10000, freeMargin: 9000, accountCurrency: "USD",
  positions: [{
    ticket: 12345, broker: "MT5", source: "MANUAL", valuationStatus: "VERIFIED",
    unrealizedProfitUsd: 25.5, accountRef: "acct-7", accountMode: "DEMO",
    symbol: "XAUUSD", direction: "BUY", volume: 0.1
  }]
};

test("MT4 and MT5 expose optional verified prop-firm telemetry to the server policy gate", async () => {
  const mt4 = createMt4BridgeAdapter({
    baseUrl: "https://mt4-bridge.example.test", apiToken: "server-side-mt4-token-long-enough",
    brokerCode: "FXPRO_MT4", now: () => now,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({
      ...mt4Payload, propFirmRisk: risk(mt4Scope)
    }) })
  });
  const mt5 = createMt5BridgeAdapter({
    baseUrl: "https://mt5-bridge.example.test", apiToken: "server-side-mt5-token-long-enough",
    brokerCode: "MT5", now: () => now,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({
      ...mt5Payload, propFirmRisk: risk(mt5Scope)
    }) })
  });
  assert.equal((await mt4.loadSnapshot(mt4Scope)).propFirmRisk.accountRef, "demo-42");
  assert.equal((await mt5.loadSnapshot(mt5Scope)).propFirmRisk.accountRef, "acct-7");
});

test("MT4 and MT5 reject cross-account or stale prop-firm telemetry without breaking ordinary snapshots", async () => {
  for (const [factory, scope, payload, options] of [
    [createMt4BridgeAdapter, mt4Scope, mt4Payload, { brokerCode: "FXPRO_MT4" }],
    [createMt5BridgeAdapter, mt5Scope, mt5Payload, { brokerCode: "MT5" }]
  ]) {
    const create = response => factory({
      baseUrl: "https://bridge.example.test", apiToken: "server-side-bridge-token-long-enough",
      now: () => now, fetchImpl: async () => ({ ok: true, status: 200, json: async () => response }),
      ...options
    });
    assert.equal((await create(payload).loadSnapshot(scope)).propFirmRisk, undefined);
    await assert.rejects(() => create({
      ...payload, propFirmRisk: risk({ ...scope, accountRef: "other-account" })
    }).loadSnapshot(scope), /prop-firm risk telemetry rejected/);
    await assert.rejects(() => create({
      ...payload, propFirmRisk: { ...risk(scope), asOf: new Date(now - 5000).toISOString() }
    }).loadSnapshot(scope), /prop-firm risk telemetry rejected/);
  }
});

test("API/FIX gateway snapshots validate the same prop-firm telemetry contract", async () => {
  const scope = {
    userId: "11111111-1111-4111-8111-111111111111", broker: "BROKER_API",
    accountRef: "funded-api-1", accountMode: "DEMO"
  };
  const portfolio = {
    userId: scope.userId, broker: scope.broker,
    accountRef: scope.accountRef, accountMode: scope.accountMode,
    source: "BROKER_GATEWAY", asOf: new Date(now).toISOString(),
    maxAgeMs: 3000, positions: [], propFirmRisk: risk(scope)
  };
  const adapter = createBrokerGatewayAdapter({
    brokerCode: "BROKER_API", transport: "API",
    baseUrl: "https://gateway.example.test",
    apiToken: "server-side-gateway-token-long-enough",
    now: () => now,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => portfolio })
  });
  assert.equal((await adapter.loadSnapshot(scope)).propFirmRisk.userId, scope.userId);

  const invalid = createBrokerGatewayAdapter({
    brokerCode: "BROKER_API", transport: "API",
    baseUrl: "https://gateway.example.test",
    apiToken: "server-side-gateway-token-long-enough",
    now: () => now,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({
      ...portfolio,
      propFirmRisk: risk({ ...scope, userId: "someone-else" })
    }) })
  });
  await assert.rejects(() => invalid.loadSnapshot(scope), /prop-firm risk telemetry rejected/);
});
