import { createBrokerAdapterRegistry } from "./broker-adapter-contract.js";
import { createMt5BridgeAdapter } from "./mt5-bridge-adapter.js";

/**
 * Builds one server-side MT5 bridge adapter per explicitly configured broker
 * connection. Configuration values (especially apiToken) must come only from
 * trusted server-side secrets; never pass browser-supplied configuration.
 *
 * Example:
 * {
 *   EXNESS_MT5: { baseUrl: "https://...", apiToken: process.env.EXNESS_MT5_TOKEN },
 *   JUSTMARKETS_MT5: { baseUrl: "https://...", apiToken: process.env.JUSTMARKETS_MT5_TOKEN }
 * }
 */
export function createMt5BridgeAdapterRegistry(configurations, sharedOptions = {}) {
  if (!configurations || typeof configurations !== "object" || Array.isArray(configurations)) {
    throw new TypeError("MT5 bridge configurations must be a named object.");
  }
  const adapters = {};
  for (const [brokerCode, configuration] of Object.entries(configurations)) {
    if (!configuration || typeof configuration !== "object" || Array.isArray(configuration)) {
      throw new TypeError(`Invalid MT5 bridge configuration for ${brokerCode}.`);
    }
    adapters[brokerCode] = createMt5BridgeAdapter({
      ...sharedOptions,
      ...configuration,
      brokerCode
    });
  }
  return createBrokerAdapterRegistry(adapters);
}


/**
 * Build a multi-broker MT5 registry from server environment variables.
 *
 * MT5_BRIDGE_BROKER_CODES is a comma-separated allowlist of normalized broker
 * adapter codes, e.g. EXNESS_MT5,JUSTMARKETS_MT5. Each code requires its own
 * <CODE>_BRIDGE_URL and <CODE>_BRIDGE_API_TOKEN secrets. An incomplete entry
 * fails the whole registry closed instead of silently omitting a broker.
 */
export function createMt5BridgeAdapterRegistryFromEnv({ env = process.env, ...sharedOptions } = {}) {
  if (!env || typeof env !== "object") throw new TypeError("A server environment object is required.");
  const rawCodes = env.MT5_BRIDGE_BROKER_CODES;
  if (!rawCodes) return createBrokerAdapterRegistry({});
  if (typeof rawCodes !== "string" || rawCodes.length > 2048) {
    throw new TypeError("MT5_BRIDGE_BROKER_CODES must be a comma-separated string.");
  }
  const codes = rawCodes.split(",").map(value => value.trim()).filter(Boolean);
  if (!codes.length || new Set(codes).size !== codes.length) {
    throw new TypeError("MT5 bridge broker codes must be non-empty and unique.");
  }
  const configurations = {};
  for (const brokerCode of codes) {
    if (!/^[A-Z][A-Z0-9_]{1,31}_MT5$/.test(brokerCode)) {
      throw new TypeError(`Invalid MT5 broker code: ${brokerCode}`);
    }
    const prefix = brokerCode.replace(/[^A-Z0-9_]/g, "");
    const baseUrl = env[`${prefix}_BRIDGE_URL`];
    const apiToken = env[`${prefix}_BRIDGE_API_TOKEN`];
    if (!baseUrl || !apiToken) {
      throw new Error(`MT5 bridge credentials are incomplete for ${brokerCode}.`);
    }
    configurations[brokerCode] = {
      baseUrl,
      apiToken,
      allowDemoClose: env[`${prefix}_DEMO_CLOSE_ENABLED`] === "true",
      allowRealRead: env[`${prefix}_REAL_READ_ENABLED`] === "true",
      allowRealClose: env[`${prefix}_REAL_CLOSE_ENABLED`] === "true"
    };
  }
  return createMt5BridgeAdapterRegistry(configurations, sharedOptions);
}
