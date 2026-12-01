import test from "node:test";
import assert from "node:assert/strict";
import { createMt4BridgeAdapter } from "../lib/mt4-bridge-adapter.js";
import { createMt5BridgeAdapter } from "../lib/mt5-bridge-adapter.js";
import { createBrokerGatewayAdapter } from "../lib/broker-gateway-adapter.js";

const token = "server-side-test-token-that-is-long-enough";
const inertFetch = async () => {
  throw new Error("Unexpected network request in capability contract test.");
};

test("MT4 terminal bridge is monitoring/close-only and never advertises REAL opening", () => {
  const adapter = createMt4BridgeAdapter({
    baseUrl: "https://mt4-bridge.example.test",
    apiToken: token,
    brokerCode: "FXPRO_MT4",
    fetchImpl: inertFetch,
    allowRealRead: true,
    allowRealClose: true
  });

  assert.equal(adapter.capabilities.openReal, false);
  assert.equal(typeof adapter.placeRealOrder, "undefined");
});

test("MT5 terminal bridge is monitoring/close-only and never advertises REAL opening", () => {
  const adapter = createMt5BridgeAdapter({
    baseUrl: "https://mt5-bridge.example.test",
    apiToken: token,
    brokerCode: "EXNESS_MT5",
    fetchImpl: inertFetch,
    allowRealRead: true,
    allowRealClose: true
  });

  assert.equal(adapter.capabilities.openReal, false);
  assert.equal(typeof adapter.placeRealOrder, "undefined");
});

test("API/FIX gateway REAL opening remains opt-in and requires an explicit server flag", () => {
  const disabled = createBrokerGatewayAdapter({
    brokerCode: "BROKER_API",
    transport: "API",
    baseUrl: "https://gateway.example.test",
    apiToken: token,
    fetchImpl: inertFetch
  });
  assert.equal(disabled.capabilities.openReal, false);
  assert.equal(typeof disabled.placeRealOrder, "function");

  const enabled = createBrokerGatewayAdapter({
    brokerCode: "BROKER_API",
    transport: "API",
    baseUrl: "https://gateway.example.test",
    apiToken: token,
    fetchImpl: inertFetch,
    allowRealOpen: true
  });
  assert.equal(enabled.capabilities.openReal, true);
  assert.equal(typeof enabled.placeRealOrder, "function");
});
