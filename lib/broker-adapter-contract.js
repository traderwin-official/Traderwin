const validText = value => typeof value === "string" && value.trim().length > 0;
const finite = value => typeof value === "number" && Number.isFinite(value);

// Built-in transports currently implemented by this repository. Broker brands
// (FxPro, Exness, JustMarkets, etc.) are deliberately not hard-coded here:
// several brands expose MT4/MT5 accounts, while others require their own API.
export const SUPPORTED_BROKERS = Object.freeze(["DERIV", "MT5"]);
export const ACCOUNT_MODES = Object.freeze(["DEMO", "REAL"]);

export function isBrokerCode(value) {
  return typeof value === "string" && /^[A-Z][A-Z0-9_]{1,31}$/.test(value);
}

/**
 * Shared validation boundary for broker portfolio adapters. This deliberately
 * accepts only verified USD P&L; adapters must not guess contract sizes or FX
 * conversion rates. Broker-specific identity is retained for close requests.
 *
 * A broker code identifies a configured adapter/connection, not a claim that
 * every broker brand is supported. New adapters must be explicitly registered.
 */
export function validateBrokerPortfolioSnapshot(snapshot, scope, now = Date.now()) {
  if (!scope || !validText(scope.userId) || !ACCOUNT_MODES.includes(scope.accountMode) ||
      !isBrokerCode(scope.broker) || !validText(scope.accountRef)) {
    return { ok: false, reason: "INVALID_ACCOUNT_SCOPE" };
  }
  if (!snapshot || snapshot.userId !== scope.userId ||
      snapshot.accountMode !== scope.accountMode || snapshot.broker !== scope.broker ||
      snapshot.accountRef !== scope.accountRef ||
      !Array.isArray(snapshot.positions) || !validText(snapshot.source) ||
      !validText(snapshot.asOf) || !Number.isFinite(Date.parse(snapshot.asOf)) ||
      !Number.isSafeInteger(snapshot.maxAgeMs) || snapshot.maxAgeMs <= 0) {
    return { ok: false, reason: "INVALID_MARKET_SNAPSHOT" };
  }
  const ageMs = now - Date.parse(snapshot.asOf);
  if (ageMs < 0 || ageMs > snapshot.maxAgeMs) return { ok: false, reason: "STALE_MARKET_DATA", ageMs };
  for (const position of snapshot.positions) {
    if (!position || position.userId !== scope.userId ||
        position.accountMode !== scope.accountMode || position.broker !== scope.broker ||
        position.accountRef !== scope.accountRef ||
        !validText(position.id) || !["BOT", "MANUAL"].includes(position.source) ||
        position.status !== "OPEN" || !finite(position.profitUsd) ||
        position.profitCurrency !== "USD") {
      return { ok: false, reason: "UNVERIFIED_POSITION_OR_USD_VALUATION" };
    }
  }
  return { ok: true, ageMs, positionCount: snapshot.positions.length };
}

export function createBrokerAdapterRegistry(adapters = {}) {
  if (!adapters || typeof adapters !== "object" || Array.isArray(adapters)) {
    throw new TypeError("Broker adapters must be supplied as a named object.");
  }
  const registry = new Map();
  for (const [broker, adapter] of Object.entries(adapters)) {
    if (!isBrokerCode(broker)) throw new TypeError(`Invalid broker adapter key: ${broker}`);
    if (!adapter || adapter.broker !== broker || typeof adapter.loadSnapshot !== "function" ||
        typeof adapter.closePosition !== "function") {
      throw new TypeError(`Invalid ${broker} portfolio adapter.`);
    }
    registry.set(broker, adapter);
  }
  return Object.freeze({
    supports: broker => registry.has(broker),
    get: broker => registry.get(broker) || null,
    getCapabilities: broker => {
      const adapter = registry.get(broker);
      if (!adapter) return null;
      const configured = adapter.capabilities || {};
      return Object.freeze({
        readDemo: configured.readDemo !== false,
        readReal: configured.readReal === true,
        closeDemo: configured.closeDemo === true,
        closeReal: configured.closeReal === true,
        openReal: configured.openReal === true && typeof adapter.placeRealOrder === "function"
      });
    },
    list: () => [...registry.keys()]
  });
}
