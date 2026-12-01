import { isBrokerCode } from "./broker-adapter-contract.js";
import { validateRealAuthorization } from "./real-account-authorization.js";
import { validatePropFirmRiskTelemetry } from "./prop-firm-risk-telemetry.js";

const validText = value => typeof value === "string" && value.trim().length > 0;
const validUserId = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const finite = value => typeof value === "number" && Number.isFinite(value);

function safeAccountRef(value) {
  if (!validText(value) || value.length > 160) throw new RangeError("Invalid MT5 account reference.");
  return value;
}

/**
 * Server-only client for a separately hosted MT5 terminal bridge.
 * Supports separate DEMO and REAL account scopes. REAL monitoring and closes
 * require independent server-side flags and short-lived trusted authorization;
 * REAL closes also require explicit live-action confirmation. The bridge must
 * run beside a logged-in MT5 terminal; Vercel cannot load Windows terminals.
 */
export function createMt5BridgeAdapter({
  baseUrl,
  apiToken,
  brokerCode = "MT5",
  instrumentMapper = null,
  serverName = null,
  fetchImpl = globalThis.fetch,
  maxQuoteAgeMs = 5000,
  maxBrokerHeartbeatAgeMs = 5000,
  allowDemoClose = false,
  allowRealRead = false,
  allowRealClose = false,
  now = () => Date.now()
} = {}) {
  let endpoint;
  try { endpoint = new URL(baseUrl); } catch { throw new TypeError("A valid MT5 bridge URL is required."); }
  if (!isBrokerCode(brokerCode) || !(brokerCode === "MT5" || brokerCode.endsWith("_MT5")) ||
      endpoint.protocol !== "https:" || !validText(apiToken) || apiToken.length < 24 ||
      (instrumentMapper !== null && (typeof instrumentMapper.resolve !== "function" || !validText(serverName))) ||
      typeof fetchImpl !== "function" || !Number.isSafeInteger(maxQuoteAgeMs) || maxQuoteAgeMs <= 0 ||
      !Number.isSafeInteger(maxBrokerHeartbeatAgeMs) || maxBrokerHeartbeatAgeMs <= 0 ||
      typeof allowDemoClose !== "boolean" || typeof allowRealRead !== "boolean" ||
      typeof allowRealClose !== "boolean" || typeof now !== "function") {
    throw new TypeError("MT5 bridge requires HTTPS, a server-side token, fetch, a positive quote-age limit and explicit close configuration.");
  }
  const root = endpoint.toString().replace(/\/$/, "");

  async function request(path, options = {}) {
    const response = await fetchImpl(`${root}${path}`, {
      method: options.method || "GET",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        Accept: "application/json",
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : {})
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error(`MT5 bridge request failed (${response.status}).`);
    const payload = await response.json();
    if (!payload || typeof payload !== "object") throw new Error("Invalid MT5 bridge response.");
    return payload;
  }

  return {
    broker: brokerCode,
    capabilities: Object.freeze({
      readDemo: true, readReal: allowRealRead,
      closeDemo: allowDemoClose, closeReal: allowRealClose,
      openReal: false
    }),
    async discoverAccounts({ userId, accountMode } = {}) {
      if (!validUserId(userId) || !["DEMO", "REAL"].includes(accountMode)) {
        throw new TypeError("MT5 account discovery requires an authenticated user ID and DEMO or REAL mode.");
      }
      const payload = await request("/v1/accounts", {
        method: "POST", body: { userId, accountMode }
      });
      if (payload.broker !== brokerCode || payload.userId !== userId || !Array.isArray(payload.accounts) || payload.accounts.length > 50) {
        throw new Error("MT5 account discovery response identity is invalid.");
      }
      const seen = new Set();
      return payload.accounts.map(account => {
        const accountRef = account?.accountRef;
        if (!validText(accountRef) || accountRef.length > 160 || seen.has(accountRef) ||
            account.accountMode !== accountMode || account.connected !== true ||
            !validText(account.serverName) || !/^[A-Z]{3}$/.test(account.currency || "")) {
          throw new Error("MT5 account discovery returned an unverified or duplicate account.");
        }
        seen.add(accountRef);
        return Object.freeze({
          broker: brokerCode, accountRef, accountMode, serverName: account.serverName,
          currency: account.currency, connected: true
        });
      });
    },
    async loadSnapshot(scope, { realAuthorization = null } = {}) {
      if (!scope || !validText(scope.userId) || !["DEMO", "REAL"].includes(scope.accountMode) ||
          !validText(scope.accountRef) || scope.accountRef.length > 160) {
        throw new Error("MT5 snapshot requires a valid user, account reference and DEMO or REAL account mode.");
      }
      if (scope.accountMode === "REAL") {
        if (!allowRealRead || !validateRealAuthorization(realAuthorization, scope, now()).ok) {
          throw new Error("MT5 REAL account monitoring requires enabled server configuration and fresh account-bound user authorization.");
        }
      }
      if (scope?.broker !== brokerCode) {
        throw new Error("MT5 bridge broker adapter does not match the requested broker connection.");
      }
      const accountRef = safeAccountRef(scope.accountRef);
      const payload = await request(`/v1/accounts/${encodeURIComponent(accountRef)}/portfolio`);
      if (payload.userId !== scope.userId || payload.accountRef !== accountRef ||
          payload.broker !== brokerCode || payload.accountMode !== scope.accountMode ||
          payload.connected !== true || !validText(payload.quoteSource) ||
          !validText(payload.asOf) || !payload.emergency) {
        throw new Error("MT5 bridge account identity or connection status could not be verified.");
      }
      const asOfMs = Date.parse(payload.asOf);
      const observedNow = now();
      const ageMs = observedNow - asOfMs;
      const providerMaxAge = payload.maxQuoteAgeMs;
      if (!Number.isFinite(asOfMs) || !Number.isFinite(observedNow) ||
          !Number.isSafeInteger(providerMaxAge) || providerMaxAge <= 0 ||
          ageMs < 0 || ageMs > Math.min(providerMaxAge, maxQuoteAgeMs)) {
        throw new Error("MT5 bridge quote timestamp is stale, future-dated or outside the allowed freshness window.");
      }

      const emergency = payload.emergency;
      const heartbeatMs = Date.parse(emergency?.brokerHeartbeatAsOf);
      const heartbeatMaxAge = emergency?.maxBrokerHeartbeatAgeMs;
      const heartbeatAge = observedNow - heartbeatMs;
      if (typeof emergency?.marketDataConnected !== "boolean" ||
          typeof emergency?.brokerConnected !== "boolean" ||
          typeof emergency?.killSwitchActive !== "boolean" ||
          !Number.isFinite(heartbeatMs) ||
          !Number.isSafeInteger(heartbeatMaxAge) || heartbeatMaxAge <= 0 ||
          heartbeatAge < 0 || heartbeatAge > Math.min(heartbeatMaxAge, maxBrokerHeartbeatAgeMs)) {
        throw new Error("MT5 bridge emergency state or broker heartbeat is missing, stale or invalid.");
      }

      const positions = payload.positions;
      if (!Array.isArray(positions)) throw new Error("MT5 bridge did not return a positions array.");
      const seenTickets = new Set();
      const normalized = positions.map(position => {
        const ticket = String(position?.ticket ?? "");
        if (!position || !validText(ticket) || seenTickets.has(ticket) ||
            position.broker !== brokerCode || !["BOT", "MANUAL"].includes(position.source) ||
            !finite(position.unrealizedProfitUsd) || position.valuationStatus !== "VERIFIED" ||
            position.accountRef !== accountRef || position.accountMode !== scope.accountMode ||
            (scope.accountMode === "REAL" && position.liveValuationVerified !== true) ||
            !validText(position.symbol) || !["BUY", "SELL"].includes(position.direction) ||
            !finite(position.volume) || position.volume <= 0) {
          throw new Error("MT5 position has unverified identity, instrument or USD valuation.");
        }
        seenTickets.add(ticket);
        const instrument = instrumentMapper
          ? instrumentMapper.resolve({ broker: brokerCode, server: serverName, canonicalSymbol: position.canonicalSymbol })
          : null;
        if (instrumentMapper && (!instrument || instrument.brokerSymbol !== position.symbol)) {
          throw new Error("MT5 position symbol has no exact verified broker/server instrument mapping.");
        }
        return {
          id: String(position.ticket),
          brokerPositionId: String(position.ticket),
          userId: scope.userId,
          accountMode: scope.accountMode,
          broker: brokerCode,
          accountRef,
          source: position.source,
          status: "OPEN",
          symbol: instrument ? instrument.canonicalSymbol : position.symbol,
          ...(instrument ? { brokerSymbol: position.symbol, instrumentMetadata: instrument.metadata } : {}),
          direction: position.direction,
          volume: position.volume,
          profitUsd: position.unrealizedProfitUsd,
          profitCurrency: "USD"
        };
      });
      let propFirmRisk;
      if (payload.propFirmRisk !== undefined) {
        const checkedRisk = validatePropFirmRiskTelemetry(payload.propFirmRisk, scope, observedNow);
        if (!checkedRisk.ok) throw new Error("MT5 prop-firm risk telemetry rejected: " + checkedRisk.reason);
        propFirmRisk = checkedRisk.telemetry;
      }
      return {
        userId: scope.userId,
        broker: brokerCode,
        accountRef,
        accountMode: scope.accountMode,
        connected: true,
        positions: normalized,
        source: payload.quoteSource,
        asOf: payload.asOf,
        maxAgeMs: Math.min(providerMaxAge, maxQuoteAgeMs),
        emergency,
        ...(propFirmRisk ? { propFirmRisk } : {})
      };
    },

    async closePosition(position, {
      idempotencyKey, reason, realAuthorization = null, scope = null,
      liveActionConfirmed = false, killSwitchActive = false
    } = {}) {
      const mode = position?.accountMode;
      if (mode === "DEMO" && !allowDemoClose) {
        throw new Error("MT5 DEMO close requests are disabled until explicit end-to-end validation is enabled.");
      }
      if (mode === "REAL" && (!allowRealClose || !validateRealAuthorization(realAuthorization, scope, now()).ok ||
          scope?.broker !== brokerCode || scope?.accountMode !== "REAL" ||
          scope?.accountRef !== position?.accountRef || liveActionConfirmed !== true)) {
        throw new Error("MT5 REAL close requires enabled server configuration, fresh account-bound authorization and explicit live action confirmation.");
      }
      if (killSwitchActive === true) throw new Error("MT5 close requests are blocked while the kill switch is active.");
      if (position?.broker !== brokerCode || !["DEMO", "REAL"].includes(mode) ||
          !validText(position.brokerPositionId) || !["BOT", "MANUAL"].includes(position.source) ||
          !validText(idempotencyKey) || !validText(reason)) {
        throw new TypeError("Only a validated MT5 DEMO or explicitly authorized REAL position can be closed.");
      }
      const accountRef = safeAccountRef(position.accountRef);
      const result = await request(
        `/v1/accounts/${encodeURIComponent(accountRef)}/positions/${encodeURIComponent(position.brokerPositionId)}/close`,
        {
          method: "POST",
          idempotencyKey,
          body: {
            accountMode: mode,
            reason,
            expectedPositionSource: position.source
          }
        }
      );
      return {
        closed: result.closed === true,
        status: validText(result.status) ? result.status : "UNKNOWN",
        brokerDealId: result.dealId ? String(result.dealId) : null
      };
    }
  };
}

/**
 * Server-side configuration helper. Returns null when MT5 is not provisioned;
 * partial configuration is an error. Never call this from browser code.
 */
export function createMt5BridgeAdapterFromEnv({ env = process.env, ...options } = {}) {
  const baseUrl = env.MT5_BRIDGE_URL;
  const apiToken = env.MT5_BRIDGE_API_TOKEN;
  const brokerCode = env.MT5_BRIDGE_BROKER_CODE || "MT5";
  if (!baseUrl && !apiToken) return null;
  if (!baseUrl || !apiToken) {
    throw new Error("MT5 bridge configuration is incomplete; both server-side URL and API token are required.");
  }
  return createMt5BridgeAdapter({
    ...options,
    baseUrl,
    apiToken,
    brokerCode,
    allowDemoClose: env.MT5_DEMO_CLOSE_ENABLED === "true",
    allowRealRead: env.MT5_REAL_READ_ENABLED === "true",
    allowRealClose: env.MT5_REAL_CLOSE_ENABLED === "true"
  });
}
