import test from "node:test";
import assert from "node:assert/strict";
import { createBrokerExecutionRegistry } from "../lib/broker-execution-contract.js";

function adapter(accountMode = "DEMO") {
  return {
    broker: "MT5",
    accountMode,
    async connect(scope) {
      return { connected: true, broker: "MT5", accountMode, accountRef: scope.accountRef,
        server: "FxPro-MT5-Demo", terminalId: "terminal-1", heartbeatAt: new Date().toISOString() };
    },
    async getConnectionStatus(scope) {
      return { connected: true, accountMode, accountRef: scope.accountRef, heartbeatAt: new Date().toISOString() };
    },
    async loadSnapshot(scope) {
      return { accountMode, accountRef: scope.accountRef, asOf: new Date().toISOString(), positions: [] };
    },
    async submitOrder() { return { accepted: true, orderId: "order-1", status: "ACCEPTED" }; },
    async modifyProtection() { return { updated: true }; },
    async closePosition() { return { accepted: true }; },
    async disconnect() { return { disconnected: true }; },
    async health() { return { healthy: true }; }
  };
}

const demoScope = { userId: "user-1", broker: "MT5", accountMode: "DEMO", accountRef: "demo-123" };
const order = { symbol: "EURUSD", direction: "BUY", volume: 0.01, stopLoss: 1.08,
  takeProfit: 1.09, idempotencyKey: "idem-1", accountMode: "DEMO" };

test("DEMO connection verifies the terminal-reported account identity and mode", async () => {
  const registry = createBrokerExecutionRegistry({ adapters: { "MT5:DEMO": adapter() } });
  const result = await registry.connect(demoScope, {});
  assert.equal(result.connected, true);
  assert.equal(result.accountMode, "DEMO");
  assert.equal(result.accountRef, demoScope.accountRef);
});

test("DEMO order submission requires broker confirmation and a matching account mode", async () => {
  const registry = createBrokerExecutionRegistry({ adapters: { "MT5:DEMO": adapter() } });
  const result = await registry.submitOrder(demoScope, order);
  assert.equal(result.orderId, "order-1");
  await assert.rejects(() => registry.submitOrder(demoScope, { ...order, accountMode: "REAL" }));
});

test("REAL connection and orders remain locked without explicit authorization", async () => {
  const registry = createBrokerExecutionRegistry({ adapters: { "MT5:REAL": adapter("REAL") } });
  const realScope = { ...demoScope, accountMode: "REAL", accountRef: "real-123" };
  await assert.rejects(() => registry.connect(realScope, {}), /REAL broker execution is locked/);
  await assert.rejects(() => registry.submitOrder(realScope, { ...order, accountMode: "REAL" }), /REAL broker execution is locked/);
});

test("REAL execution requires an authorization callback that explicitly returns true", async () => {
  const registry = createBrokerExecutionRegistry({
    adapters: { "MT5:REAL": adapter("REAL") },
    authorizeReal: async ({ userId, accountRef, action }) =>
      userId === "user-1" && accountRef === "real-123" && action === "SUBMIT_ORDER"
  });
  const realScope = { ...demoScope, accountMode: "REAL", accountRef: "real-123" };
  const result = await registry.submitOrder(realScope, { ...order, accountMode: "REAL" });
  assert.equal(result.accepted, true);
});

test("an adapter cannot be registered under a different broker or account mode", () => {
  assert.throws(() => createBrokerExecutionRegistry({
    adapters: { "MT5:REAL": adapter("DEMO") }
  }), /must match/);
});

test("connection status rejects an unverified or disconnected terminal", async () => {
  const bad = { ...adapter(), async getConnectionStatus() {
    return { connected: false, accountMode: "DEMO", accountRef: "demo-123", heartbeatAt: "" };
  }};
  const registry = createBrokerExecutionRegistry({ adapters: { "MT5:DEMO": bad } });
  await assert.rejects(() => registry.getConnectionStatus(demoScope), /unverified/);
});
