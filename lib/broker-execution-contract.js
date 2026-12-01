const validText = value => typeof value === "string" && value.trim().length > 0;
const finitePositive = value => typeof value === "number" && Number.isFinite(value) && value > 0;

export const BROKER_EXECUTION_MODES = Object.freeze(["DEMO", "REAL"]);

/**
 * Strict execution boundary shared by broker-specific terminal bridges.
 * This registry does not implement broker connectivity itself. It prevents
 * adapters from bypassing account-mode checks and requires broker-confirmed
 * execution methods before an adapter can be registered.
 */
export function createBrokerExecutionRegistry({
  adapters = {},
  authorizeReal = async () => false
} = {}) {
  if (!adapters || typeof adapters !== "object" || typeof authorizeReal !== "function") {
    throw new TypeError("Broker execution registry requires adapters and an authorization function.");
  }

  const registry = new Map();
  for (const [key, adapter] of Object.entries(adapters)) {
    const [broker, mode] = key.split(":");
    if (!validText(broker) || !BROKER_EXECUTION_MODES.includes(mode) ||
        !adapter || adapter.broker !== broker || adapter.accountMode !== mode) {
      throw new TypeError("Execution adapter key, broker and account mode must match.");
    }
    for (const method of ["connect", "getConnectionStatus", "loadSnapshot", "submitOrder",
      "modifyProtection", "closePosition", "disconnect", "health"]) {
      if (typeof adapter[method] !== "function") {
        throw new TypeError(`Broker execution adapter is missing ${method}().`);
      }
    }
    registry.set(key, adapter);
  }

  function resolve(scope) {
    if (!scope || !validText(scope.userId) || !validText(scope.broker) ||
        !validText(scope.accountRef) || !BROKER_EXECUTION_MODES.includes(scope.accountMode)) {
      throw new TypeError("A complete, verified broker account scope is required.");
    }
    const adapter = registry.get(`${scope.broker}:${scope.accountMode}`);
    if (!adapter) throw new Error("Broker execution is not configured for this account mode.");
    return adapter;
  }

  async function assertMode(scope, action) {
    if (scope.accountMode === "REAL") {
      const authorized = await authorizeReal({
        userId: scope.userId,
        broker: scope.broker,
        accountRef: scope.accountRef,
        action
      });
      if (authorized !== true) throw new Error("REAL broker execution is locked pending explicit authorization.");
    }
  }

  return Object.freeze({
    supports: (broker, mode) => registry.has(`${broker}:${mode}`),
    async connect(scope, input) {
      const adapter = resolve(scope);
      await assertMode(scope, "CONNECT");
      const result = await adapter.connect(scope, input);
      if (!result || result.connected !== true || result.accountMode !== scope.accountMode ||
          result.accountRef !== scope.accountRef || result.broker !== scope.broker ||
          !validText(result.server) || !validText(result.terminalId) ||
          !validText(result.heartbeatAt)) {
        throw new Error("Broker terminal did not verify the requested account identity and mode.");
      }
      return result;
    },
    async getConnectionStatus(scope) {
      const adapter = resolve(scope);
      await assertMode(scope, "STATUS");
      const status = await adapter.getConnectionStatus(scope);
      if (!status || status.accountMode !== scope.accountMode ||
          status.accountRef !== scope.accountRef || status.connected !== true ||
          !validText(status.heartbeatAt)) {
        throw new Error("Broker connection is disconnected or its identity/heartbeat is unverified.");
      }
      return status;
    },
    async loadSnapshot(scope) {
      const adapter = resolve(scope);
      await assertMode(scope, "SNAPSHOT");
      const snapshot = await adapter.loadSnapshot(scope);
      if (!snapshot || snapshot.accountMode !== scope.accountMode ||
          snapshot.accountRef !== scope.accountRef || !Array.isArray(snapshot.positions) ||
          !validText(snapshot.asOf)) {
        throw new Error("Broker snapshot does not match the verified account.");
      }
      return snapshot;
    },
    async submitOrder(scope, order) {
      const adapter = resolve(scope);
      await assertMode(scope, "SUBMIT_ORDER");
      if (!order || !validText(order.symbol) || !["BUY", "SELL"].includes(order.direction) ||
          !finitePositive(order.volume) || !finitePositive(order.stopLoss) ||
          !finitePositive(order.takeProfit) || !validText(order.idempotencyKey) ||
          order.accountMode !== scope.accountMode) {
        throw new TypeError("Order must include symbol, direction, volume, SL, final TP, idempotency key and matching account mode.");
      }
      const result = await adapter.submitOrder(scope, order);
      if (!result || result.accepted !== true || !validText(String(result.orderId ?? "")) ||
          !["ACCEPTED", "FILLED", "PARTIALLY_FILLED"].includes(result.status)) {
        throw new Error("Broker did not confirm acceptance of the order.");
      }
      return result;
    },
    async modifyProtection(scope, position, protection) {
      const adapter = resolve(scope);
      await assertMode(scope, "MODIFY_PROTECTION");
      if (!position || !validText(String(position.ticket ?? "")) ||
          position.accountRef !== scope.accountRef || position.accountMode !== scope.accountMode ||
          !protection || (!finitePositive(protection.stopLoss) && !finitePositive(protection.takeProfit))) {
        throw new TypeError("Protection update must target a position on the verified account.");
      }
      return adapter.modifyProtection(scope, position, protection);
    },
    async closePosition(scope, position, request) {
      const adapter = resolve(scope);
      await assertMode(scope, "CLOSE_POSITION");
      if (!position || !validText(String(position.ticket ?? "")) ||
          position.accountRef !== scope.accountRef || position.accountMode !== scope.accountMode ||
          !request || !validText(request.idempotencyKey) || !validText(request.reason)) {
        throw new TypeError("Close request must target a position on the verified account with an idempotency key.");
      }
      return adapter.closePosition(scope, position, request);
    },
    async disconnect(scope) {
      const adapter = resolve(scope);
      await assertMode(scope, "DISCONNECT");
      return adapter.disconnect(scope);
    },
    async health(scope) {
      const adapter = resolve(scope);
      await assertMode(scope, "HEALTH");
      return adapter.health(scope);
    }
  });
}
