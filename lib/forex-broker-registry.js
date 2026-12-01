import { createBrokerAdapterRegistry } from "./broker-adapter-contract.js";
import { createMt4BridgeAdapterRegistryFromEnv } from "./mt4-bridge-registry.js";
import { createMt5BridgeAdapterRegistryFromEnv } from "./mt5-bridge-registry.js";
import { createBrokerGatewayAdapter } from "./broker-gateway-adapter.js";

/**
 * Unified, server-only registry for explicitly provisioned MT4/MT5 terminal
 * bridges and official API/FIX gateways. Custom adapters remain injectable
 * only from trusted server code; browser input cannot register a transport.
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
  const gatewayCodes = String(env.BROKER_GATEWAY_CODES || "").split(",").map(code => code.trim()).filter(Boolean);
  for (const code of gatewayCodes) {
    const transport = env[code + "_GATEWAY_TRANSPORT"];
    const baseUrl = env[code + "_GATEWAY_URL"];
    const apiToken = env[code + "_GATEWAY_API_TOKEN"];
    if (adapters[code]) throw new TypeError("Duplicate broker adapter registration: " + code);
    adapters[code] = createBrokerGatewayAdapter({
      ...sharedOptions,
      brokerCode: code, transport, baseUrl, apiToken,
      allowDemoClose: env[code + "_ALLOW_DEMO_CLOSE"] === "true",
      allowRealRead: env[code + "_ALLOW_REAL_READ"] === "true",
      allowRealClose: env[code + "_ALLOW_REAL_CLOSE"] === "true",
      allowRealOpen: env[code + "_ALLOW_REAL_OPEN"] === "true"
    });
  }
  for (const [code, adapter] of Object.entries(extraAdapters)) {
    if (adapters[code]) throw new TypeError("Duplicate broker adapter registration: " + code);
    adapters[code] = adapter;
  }
  return createBrokerAdapterRegistry(adapters);
}
