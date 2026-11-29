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
