import { createBrokerAdapterRegistry } from "./broker-adapter-contract.js";
import { createMt4BridgeAdapter } from "./mt4-bridge-adapter.js";

export function createMt4BridgeAdapterRegistry(configurations, sharedOptions = {}) {
  if (!configurations || typeof configurations !== "object" || Array.isArray(configurations)) {
    throw new TypeError("MT4 bridge configurations must be a named object.");
  }
  const adapters = {};
  for (const [brokerCode, configuration] of Object.entries(configurations)) {
    if (!configuration || typeof configuration !== "object" || Array.isArray(configuration)) {
      throw new TypeError("Invalid MT4 bridge configuration for " + brokerCode + ".");
    }
    adapters[brokerCode] = createMt4BridgeAdapter({ ...sharedOptions, ...configuration, brokerCode });
  }
  return createBrokerAdapterRegistry(adapters);
}

export function createMt4BridgeAdapterRegistryFromEnv({ env = process.env, ...sharedOptions } = {}) {
  if (!env || typeof env !== "object") throw new TypeError("A server environment object is required.");
  const raw = env.MT4_BRIDGE_BROKER_CODES;
  if (!raw) return createBrokerAdapterRegistry({});
  if (typeof raw !== "string" || raw.length > 2048) throw new TypeError("MT4_BRIDGE_BROKER_CODES must be a comma-separated string.");
  const codes = raw.split(",").map(value => value.trim()).filter(Boolean);
  if (!codes.length || new Set(codes).size !== codes.length) throw new TypeError("MT4 bridge broker codes must be non-empty and unique.");
  const configs = {};
  for (const code of codes) {
    if (!/^[A-Z][A-Z0-9_]{1,31}_MT4$/.test(code)) throw new TypeError("Invalid MT4 broker code: " + code);
    const url = env[code + "_BRIDGE_URL"];
    const token = env[code + "_BRIDGE_API_TOKEN"];
    if (!url || !token) throw new Error("MT4 bridge credentials are incomplete for " + code + ".");
    configs[code] = {
      baseUrl: url, apiToken: token,
      allowDemoClose: env[code + "_DEMO_CLOSE_ENABLED"] === "true",
      allowRealRead: env[code + "_REAL_READ_ENABLED"] === "true",
      allowRealClose: env[code + "_REAL_CLOSE_ENABLED"] === "true"
    };
  }
  return createMt4BridgeAdapterRegistry(configs, sharedOptions);
}
