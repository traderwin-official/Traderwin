import test from "node:test";
import assert from "node:assert/strict";
import { createMt5BridgeAdapterRegistry, createMt5BridgeAdapterRegistryFromEnv } from "../lib/mt5-bridge-registry.js";

const config = {
  baseUrl: "https://bridge.example.test",
  apiToken: "server-side-test-token-long-enough"
};

test("registers separate broker-scoped MT5 bridge instances", () => {
  const registry = createMt5BridgeAdapterRegistry({
    EXNESS_MT5: config,
    JUSTMARKETS_MT5: { ...config, baseUrl: "https://justmarkets-bridge.example.test" }
  });
  assert.deepEqual(registry.list(), ["EXNESS_MT5", "JUSTMARKETS_MT5"]);
  assert.equal(registry.get("EXNESS_MT5").broker, "EXNESS_MT5");
  assert.equal(registry.get("JUSTMARKETS_MT5").broker, "JUSTMARKETS_MT5");
  assert.equal(registry.get("FXPRO_MT4"), null);
});

test("rejects malformed or unconfigured MT5 bridge registrations", () => {
  assert.throws(() => createMt5BridgeAdapterRegistry(null), TypeError);
  assert.throws(() => createMt5BridgeAdapterRegistry({ "FxPro MT5": config }), TypeError);
  assert.throws(() => createMt5BridgeAdapterRegistry({ EXNESS_MT5: {} }), TypeError);
  assert.throws(() => createMt5BridgeAdapterRegistry({ EXNESS_MT5: null }), TypeError);
});

test("shared server options can inject a test clock and fetch implementation", async () => {
  const registry = createMt5BridgeAdapterRegistry(
    { EXNESS_MT5: config },
    {
      now: () => 1_000_000,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          userId: "user-1",
          broker: "EXNESS_MT5",
          accountRef: "acct-1",
          accountMode: "DEMO",
          connected: true,
          quoteSource: "MT5_TERMINAL",
          asOf: new Date(1_000_000).toISOString(),
          maxQuoteAgeMs: 3000,
          emergency: {
            marketDataConnected: true,
            brokerConnected: true,
            botEnabled: true,
            killSwitchActive: false,
            brokerHeartbeatAsOf: new Date(1_000_000).toISOString(),
            maxBrokerHeartbeatAgeMs: 5000
          },
          positions: [],
          pendingOrders: []
        })
      })
    }
  );
  const result = await registry.get("EXNESS_MT5").loadSnapshot({
    userId: "user-1",
    accountMode: "DEMO",
    broker: "EXNESS_MT5",
    accountRef: "acct-1"
  });
  assert.equal(result.positions.length, 0);
  assert.equal(result.source, "MT5_TERMINAL");
});


test("builds a multi-broker MT5 registry from isolated server-side environment secrets", () => {
  const env = {
    MT5_BRIDGE_BROKER_CODES: "EXNESS_MT5,JUSTMARKETS_MT5",
    EXNESS_MT5_BRIDGE_URL: "https://exness-bridge.example.test",
    EXNESS_MT5_BRIDGE_API_TOKEN: "exness-server-token-long-enough",
    JUSTMARKETS_MT5_BRIDGE_URL: "https://justmarkets-bridge.example.test",
    JUSTMARKETS_MT5_BRIDGE_API_TOKEN: "justmarkets-server-token-long-enough",
    EXNESS_MT5_DEMO_CLOSE_ENABLED: "true",
    JUSTMARKETS_MT5_REAL_READ_ENABLED: "true"
  };
  const registry = createMt5BridgeAdapterRegistryFromEnv({ env });
  assert.deepEqual(registry.list(), ["EXNESS_MT5", "JUSTMARKETS_MT5"]);
  assert.equal(registry.get("EXNESS_MT5").broker, "EXNESS_MT5");
  assert.equal(registry.get("JUSTMARKETS_MT5").broker, "JUSTMARKETS_MT5");
});

test("multi-broker MT5 environment configuration fails closed on incomplete or invalid entries", () => {
  assert.deepEqual(createMt5BridgeAdapterRegistryFromEnv({ env: {} }).list(), []);
  assert.throws(() => createMt5BridgeAdapterRegistryFromEnv({
    env: { MT5_BRIDGE_BROKER_CODES: "EXNESS_MT5,JUSTMARKETS_MT5", EXNESS_MT5_BRIDGE_URL: "https://x.test", EXNESS_MT5_BRIDGE_API_TOKEN: "valid-token-long-enough" }
  }), /incomplete/);
  assert.throws(() => createMt5BridgeAdapterRegistryFromEnv({
    env: { MT5_BRIDGE_BROKER_CODES: "FXPRO_MT4" }
  }), /Invalid MT5 broker code/);
  assert.throws(() => createMt5BridgeAdapterRegistryFromEnv({
    env: { MT5_BRIDGE_BROKER_CODES: "EXNESS_MT5,EXNESS_MT5" }
  }), /unique/);
});
