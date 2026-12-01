import { validateMt4PortfolioPayload, validateMt4CloseRequest } from "./mt4-bridge-contract.js";
import { isBrokerCode } from "./broker-adapter-contract.js";
import { validatePropFirmRiskTelemetry } from "./prop-firm-risk-telemetry.js";

const validText = value => typeof value === "string" && value.trim().length > 0;
const validUserId = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

/**
 * Server-only HTTP client for a separately hosted MT4 terminal bridge.
 * This is a transport client, not a broker account provisioner. The bridge
 * must independently enforce account scope, idempotency and kill-switch state.
 */
export function createMt4BridgeAdapter({
  baseUrl, apiToken, brokerCode, fetchImpl = globalThis.fetch,
  maxQuoteAgeMs = 5000, maxHeartbeatAgeMs = 5000,
  allowDemoClose = false, allowRealRead = false, allowRealClose = false,
  instrumentMapper = null, serverName = null, now = () => Date.now()
} = {}) {
  let endpoint;
  try { endpoint = new URL(baseUrl); } catch { throw new TypeError("A valid MT4 bridge URL is required."); }
  if (!isBrokerCode(brokerCode) || !brokerCode.endsWith("_MT4") ||
      endpoint.protocol !== "https:" || !validText(apiToken) || apiToken.length < 24 ||
      typeof fetchImpl !== "function" || typeof now !== "function" ||
      !Number.isSafeInteger(maxQuoteAgeMs) || maxQuoteAgeMs <= 0 ||
      !Number.isSafeInteger(maxHeartbeatAgeMs) || maxHeartbeatAgeMs <= 0 ||
      typeof allowDemoClose !== "boolean" || typeof allowRealRead !== "boolean" ||
      typeof allowRealClose !== "boolean" ||
      (instrumentMapper !== null && (typeof instrumentMapper.resolve !== "function" || !validText(serverName)))) {
    throw new TypeError("MT4 bridge requires HTTPS, a server-side token and valid safety configuration.");
  }
  const root = endpoint.toString().replace(/\/$/, "");
  async function request(path, { method = "GET", body, idempotencyKey } = {}) {
    const response = await fetchImpl(root + path, {
      method,
      headers: {
        Authorization: "Bearer " + apiToken,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error("MT4 bridge request failed (" + response.status + ").");
    const payload = await response.json();
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error("Invalid MT4 bridge response.");
    }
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
        throw new TypeError("MT4 account discovery requires an authenticated user ID and DEMO or REAL mode.");
      }
      const payload = await request("/v1/accounts", {
        method: "POST", body: { userId, accountMode }
      });
      if (payload.broker !== brokerCode || payload.userId !== userId || !Array.isArray(payload.accounts) || payload.accounts.length > 50) {
        throw new Error("MT4 account discovery response identity is invalid.");
      }
      const seen = new Set();
      return payload.accounts.map(account => {
        const accountRef = account?.accountRef;
        if (!validText(accountRef) || accountRef.length > 160 || seen.has(accountRef) ||
            account.accountMode !== accountMode || account.connected !== true ||
            !validText(account.serverName) || !/^[A-Z]{3}$/.test(account.currency || "")) {
          throw new Error("MT4 account discovery returned an unverified or duplicate account.");
        }
        seen.add(accountRef);
        return Object.freeze({
          broker: brokerCode, accountRef, accountMode, serverName: account.serverName,
          currency: account.currency, connected: true
        });
      });
    },
    async loadSnapshot(scope, { realAuthorization = null } = {}) {
      if (scope?.broker !== brokerCode || !["DEMO", "REAL"].includes(scope?.accountMode)) {
        throw new Error("MT4 bridge broker or account mode does not match the requested scope.");
      }
      if (scope.accountMode === "REAL" && !allowRealRead) {
        throw new Error("MT4 REAL monitoring is disabled by server configuration.");
      }
      if (!validText(scope.userId) || !validText(scope.accountRef) || scope.accountRef.length > 160) {
        throw new Error("Invalid MT4 account scope.");
      }
      const payload = await request("/v1/accounts/" + encodeURIComponent(scope.accountRef) + "/portfolio");
      const checked = validateMt4PortfolioPayload(payload, scope, {
        now: now(), maxQuoteAgeMs, maxHeartbeatAgeMs, realAuthorization
      });
      if (!checked.ok) throw new Error("MT4 portfolio rejected: " + checked.reason);
      const positions = checked.snapshot.positions.map(position => {
        const raw = payload.positions.find(item => String(item.ticket) === position.brokerPositionId);
        const instrument = instrumentMapper
          ? instrumentMapper.resolve({ broker: brokerCode, server: serverName, canonicalSymbol: raw?.canonicalSymbol })
          : null;
        if (instrumentMapper && (!instrument || instrument.brokerSymbol !== position.symbol)) {
          throw new Error("MT4 position symbol has no exact verified broker/server instrument mapping.");
        }
        return instrument ? Object.freeze({
          ...position, symbol: instrument.canonicalSymbol,
          brokerSymbol: position.symbol, instrumentMetadata: instrument.metadata
        }) : position;
      });
      let propFirmRisk;
      if (payload.propFirmRisk !== undefined) {
        const checkedRisk = validatePropFirmRiskTelemetry(payload.propFirmRisk, scope, now());
        if (!checkedRisk.ok) throw new Error("MT4 prop-firm risk telemetry rejected: " + checkedRisk.reason);
        propFirmRisk = checkedRisk.telemetry;
      }
      return Object.freeze({
        ...checked.snapshot,
        positions: Object.freeze(positions),
        ...(propFirmRisk ? { propFirmRisk } : {})
      });
    },
    async closePosition(position, {
      idempotencyKey, reason, realAuthorization = null, scope = null,
      liveActionConfirmed = false, killSwitchActive = false
    } = {}) {
      if (position?.accountMode === "DEMO" && !allowDemoClose) {
        throw new Error("MT4 DEMO close requests are disabled until explicit end-to-end validation is enabled.");
      }
      if (position?.accountMode === "REAL" && !allowRealClose) {
        throw new Error("MT4 REAL close requests are disabled by server configuration.");
      }
      const checked = validateMt4CloseRequest(position, {
        broker: brokerCode, accountRef: position?.accountRef, idempotencyKey, reason,
        realAuthorization, scope, now: now(), liveActionConfirmed, killSwitchActive
      });
      if (!checked.ok) throw new Error("MT4 close request rejected: " + checked.reason);
      const accountRef = encodeURIComponent(position.accountRef);
      const ticket = encodeURIComponent(checked.request.ticket);
      const result = await request("/v1/accounts/" + accountRef + "/positions/" + ticket + "/close", {
        method: "POST", idempotencyKey,
        body: {
          accountMode: checked.request.accountMode,
          reason: checked.request.reason,
          expectedPositionSource: checked.request.expectedPositionSource
        }
      });
      return {
        closed: result.closed === true,
        status: validText(result.status) ? result.status : "UNKNOWN",
        brokerDealId: result.dealId ? String(result.dealId) : null
      };
    }
  };
}
