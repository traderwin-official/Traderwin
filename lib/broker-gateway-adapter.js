import { validateBrokerPortfolioSnapshot, isBrokerCode } from "./broker-adapter-contract.js";

const validText = value => typeof value === "string" && value.trim().length > 0;
const validUserId = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

/**
 * Common HTTPS control-plane adapter for broker-owned API/FIX gateways.
 * The gateway owns native OAuth/signature/FIX session handling; this adapter
 * never stores or forwards member credentials to the browser.
 */
export function createBrokerGatewayAdapter({
  brokerCode, transport, baseUrl, apiToken, fetchImpl = globalThis.fetch,
  allowDemoClose = false, allowRealRead = false, allowRealClose = false,
  now = () => Date.now()
} = {}) {
  let endpoint;
  try { endpoint = new URL(baseUrl); } catch { throw new TypeError("A valid broker gateway URL is required."); }
  if (!isBrokerCode(brokerCode) || !["API", "FIX"].includes(transport) ||
      endpoint.protocol !== "https:" || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || !validText(apiToken) || apiToken.length < 24 ||
      typeof fetchImpl !== "function" || typeof now !== "function" ||
      typeof allowDemoClose !== "boolean" || typeof allowRealRead !== "boolean" ||
      typeof allowRealClose !== "boolean") {
    throw new TypeError("Broker gateway requires a clean HTTPS URL, a server-side token and valid transport/safety configuration.");
  }
  const root = endpoint.toString().replace(/\/$/, "");
  async function request(path, { method = "GET", body, idempotencyKey } = {}) {
    const response = await fetchImpl(root + path, {
      method,
      redirect: "error",
      headers: {
        Authorization: "Bearer " + apiToken,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error("Broker gateway request failed (" + response.status + ").");
    const payload = await response.json();
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error("Invalid broker gateway response.");
    }
    return payload;
  }
  return {
    broker: brokerCode,
    transport,
    async discoverAccounts({ userId, accountMode } = {}) {
      if (!validUserId(userId) || !["DEMO", "REAL"].includes(accountMode)) {
        throw new TypeError("Broker account discovery requires an authenticated user ID and DEMO or REAL mode.");
      }
      const payload = await request("/v1/accounts", { method: "POST", body: { userId, accountMode } });
      if (payload.broker !== brokerCode || payload.userId !== userId || !Array.isArray(payload.accounts) || payload.accounts.length > 50) {
        throw new Error("Broker account discovery response identity is invalid.");
      }
      const seen = new Set();
      return payload.accounts.map(account => {
        if (!validText(account?.accountRef) || account.accountRef.length > 160 ||
            seen.has(account.accountRef) || account.accountMode !== accountMode ||
            account.connected !== true || !validText(account.serverName) ||
            !/^[A-Z]{3}$/.test(account.currency || "")) {
          throw new Error("Broker account discovery returned an unverified or duplicate account.");
        }
        seen.add(account.accountRef);
        return Object.freeze({
          broker: brokerCode, accountRef: account.accountRef, accountMode,
          serverName: account.serverName, currency: account.currency, connected: true
        });
      });
    },
    async loadSnapshot(scope, { realAuthorization = null } = {}) {
      if (scope?.broker !== brokerCode || !["DEMO", "REAL"].includes(scope?.accountMode) ||
          !validUserId(scope?.userId) || !validText(scope?.accountRef) || scope.accountRef.length > 160) {
        throw new Error("Broker gateway account scope is invalid.");
      }
      if (scope.accountMode === "REAL") {
        if (!allowRealRead) throw new Error("Broker gateway REAL monitoring is disabled by server configuration.");
        if (!realAuthorization || realAuthorization.userId !== scope.userId ||
            realAuthorization.broker !== brokerCode || realAuthorization.accountRef !== scope.accountRef ||
            !Number.isFinite(Date.parse(realAuthorization.expiresAt)) || Date.parse(realAuthorization.expiresAt) <= now()) {
          throw new Error("Broker gateway REAL read requires a current account-bound authorization.");
        }
      }
      const payload = await request("/v1/accounts/" + encodeURIComponent(scope.accountRef) + "/portfolio");
      const checked = validateBrokerPortfolioSnapshot(payload, scope, now());
      if (!checked.ok) throw new Error("Broker gateway portfolio rejected: " + checked.reason);
      return Object.freeze({ ...payload, positions: Object.freeze(payload.positions.map(position => Object.freeze({ ...position }))) });
    },
    async closePosition(position, { idempotencyKey, scope, realAuthorization = null, liveActionConfirmed = false, killSwitchActive = null } = {}) {
      if (!position || !["DEMO", "REAL"].includes(position.accountMode) ||
          !validUserId(position.userId) || position.broker !== brokerCode ||
          !validText(position.accountRef) || position.accountRef.length > 160 ||
          !validText(position.id) || position.id.length > 160 || position.status !== "OPEN" ||
          !["BOT", "MANUAL"].includes(position.source) ||
          !validText(idempotencyKey) || idempotencyKey.length > 200 ||
          !scope || scope.userId !== position.userId || scope.broker !== brokerCode ||
          scope.accountRef !== position.accountRef || scope.accountMode !== position.accountMode) {
        throw new Error("Broker gateway close scope or position identity is invalid.");
      }
      if (position.accountMode === "DEMO" && !allowDemoClose) {
        throw new Error("Broker gateway DEMO closes are disabled until end-to-end validation is enabled.");
      }
      if (position.accountMode === "REAL") {
        if (!allowRealClose) throw new Error("Broker gateway REAL closes are disabled by server configuration.");
        if (killSwitchActive !== false || liveActionConfirmed !== true || !realAuthorization ||
            realAuthorization.userId !== position.userId || realAuthorization.broker !== brokerCode ||
            realAuthorization.accountRef !== position.accountRef ||
            !Number.isFinite(Date.parse(realAuthorization.expiresAt)) || Date.parse(realAuthorization.expiresAt) <= now()) {
          throw new Error("Broker gateway REAL close requires fresh account-bound authorization and per-action confirmation.");
        }
      }
      const result = await request("/v1/accounts/" + encodeURIComponent(position.accountRef) +
        "/positions/" + encodeURIComponent(position.id) + "/close", {
          method: "POST", idempotencyKey,
          body: { accountMode: position.accountMode, expectedPositionSource: position.source }
        });
      return {
        closed: result.closed === true,
        status: validText(result.status) ? result.status : "UNKNOWN",
        brokerDealId: result.dealId ? String(result.dealId) : null
      };
    }
  };
}
