import { createBrokerAdapterRegistry } from "./broker-adapter-contract.js";
import { createMt4BridgeAdapterRegistryFromEnv } from "./mt4-bridge-registry.js";
import { createMt5BridgeAdapterRegistryFromEnv } from "./mt5-bridge-registry.js";

/**
 * Unified, server-only registry for explicitly provisioned MT4 and MT5 broker
 * connections. Official API/FIX adapters can be added through extraAdapters
 * after their own authentication and lifecycle implementations are supplied.
 */
export function createForexBrokerAdapterRegistryFromEnv({
  env = process.env, sharedOptions = {}, extraAdapters = {}
} = {}) {
  if (!env || typeof env !== "object" || !extraAdapters ||
      typeof extraAdapters !== "object" || Array.isArray(extraAdapters)) {
    throw new TypeError("Invalid server broker registry configuration.");
  }
  const mt4 = createMt4BridgeAdapterRegistryFromEnv({ env, ...sharedOptions });
  const mt5 = createMt5BridgeAdapterRegistryFromEnv({ env, ...sharedOptions });
  const adapters = {};
  for (const code of mt4.list()) adapters[code] = mt4.get(code);
  for (const code of mt5.list()) {
    if (adapters[code]) throw new TypeError("Duplicate broker adapter registration: " + code);
    adapters[code] = mt5.get(code);
  }
  for (const [code, adapter] of Object.entries(extraAdapters)) {
    if (adapters[code]) throw new TypeError("Duplicate broker adapter registration: " + code);
    adapters[code] = adapter;
  }
  return createBrokerAdapterRegistry(adapters);
}
