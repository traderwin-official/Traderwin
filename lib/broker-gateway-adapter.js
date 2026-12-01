import { validateBrokerPortfolioSnapshot, isBrokerCode } from "./broker-adapter-contract.js";
import { validatePropFirmRiskTelemetry } from "./prop-firm-risk-telemetry.js";

const validText = value => typeof value === "string" && value.trim().length > 0;
const validUserId = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

/**
 * Common HTTPS control-plane adapter for broker-owned API/FIX gateways.
 * The gateway owns native OAuth/signature/FIX session handling; this adapter
 * never stores or forwards member credentials to the browser.
 */
export function createBrokerGatewayAdapter({
  brokerCode, transport, baseUrl, apiToken, fetchImpl = globalThis.fetch,
  allowDemoClose = false, allowRealRead = false, allowRealClose = false, allowRealOpen = false,
  now = () => Date.now()
} = {}) {
  let endpoint;
  try { endpoint = new URL(baseUrl); } catch { throw new TypeError("A valid broker gateway URL is required."); }
  if (!isBrokerCode(brokerCode) || !["API", "FIX"].includes(transport) ||
      endpoint.protocol !== "https:" || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || !validText(apiToken) || apiToken.length < 24 ||
      typeof fetchImpl !== "function" || typeof now !== "function" ||
      typeof allowDemoClose !== "boolean" || typeof allowRealRead !== "boolean" ||
      typeof allowRealClose !== "boolean" || typeof allowRealOpen !== "boolean") {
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
    capabilities: Object.freeze({
      readDemo: true, readReal: allowRealRead,
      closeDemo: allowDemoClose, closeReal: allowRealClose,
      openReal: allowRealOpen
    }),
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
      let propFirmRisk;
      if (payload.propFirmRisk !== undefined) {
        const checkedRisk = validatePropFirmRiskTelemetry(payload.propFirmRisk, scope, now());
        if (!checkedRisk.ok) throw new Error("Broker gateway prop-firm risk telemetry rejected: " + checkedRisk.reason);
        propFirmRisk = checkedRisk.telemetry;
      }
      return Object.freeze({
        ...payload,
        positions: Object.freeze(payload.positions.map(position => Object.freeze({ ...position }))),
        ...(propFirmRisk ? { propFirmRisk } : {})
      });
    },
    async placeRealOrder(order, {
      scope, idempotencyKey, realAuthorization = null, liveActionConfirmed = false,
      killSwitchActive = null, riskApproval = null
    } = {}) {
      const validNumber = value => typeof value === "number" && Number.isFinite(value) && value > 0;
      const validPrice = value => typeof value === "number" && Number.isFinite(value) && value > 0;
      const nowMs = now();
      if (!allowRealOpen) throw new Error("Broker gateway REAL order placement is disabled by server configuration.");
      if (!order || !scope || scope.accountMode !== "REAL" || scope.broker !== brokerCode ||
          !validUserId(scope.userId) || !validText(scope.accountRef) || scope.accountRef.length > 160 ||
          order.accountMode !== "REAL" || order.userId !== scope.userId ||
          order.broker !== brokerCode || order.accountRef !== scope.accountRef ||
          !validText(order.symbol) || order.symbol.length > 64 ||
          !["BUY", "SELL"].includes(order.side) || !["MARKET", "LIMIT", "STOP"].includes(order.orderType) ||
          !validNumber(order.volume) || !validPrice(order.stopLoss) || !validPrice(order.takeProfit) ||
          (order.orderType === "MARKET" && (!validPrice(order.expectedPrice) ||
            !Number.isFinite(Date.parse(order.quoteAsOf)) || nowMs - Date.parse(order.quoteAsOf) < 0 ||
            nowMs - Date.parse(order.quoteAsOf) > 5000)) ||
          (order.orderType !== "MARKET" && !validPrice(order.entryPrice)) ||
          !validText(order.clientOrderId) || order.clientOrderId.length > 120 ||
          !validText(idempotencyKey) || idempotencyKey.length > 200) {
        throw new Error("REAL order request or account scope is invalid.");
      }
      if (order.side === "BUY" && !(order.stopLoss < (order.orderType === "MARKET" ? order.expectedPrice : order.entryPrice) && order.takeProfit > (order.entryPrice || order.expectedPrice))) {
        throw new Error("BUY stop-loss and take-profit must be on the correct sides of the verified entry price.");
      }
      if (order.side === "SELL" && !(order.stopLoss > (order.entryPrice || order.expectedPrice) && order.takeProfit < (order.entryPrice || order.expectedPrice))) {
        throw new Error("SELL stop-loss and take-profit must be on the correct sides of the verified entry price.");
      }
      if (killSwitchActive !== false || liveActionConfirmed !== true || !realAuthorization ||
          realAuthorization.userId !== scope.userId || realAuthorization.broker !== brokerCode ||
          realAuthorization.accountRef !== scope.accountRef ||
          !Number.isFinite(Date.parse(realAuthorization.expiresAt)) || Date.parse(realAuthorization.expiresAt) <= nowMs ||
          Date.parse(realAuthorization.expiresAt) - nowMs > 15 * 60 * 1000) {
        throw new Error("REAL order placement requires fresh account-bound authorization, explicit per-order confirmation and an inactive kill switch.");
      }
      if (!riskApproval || riskApproval.approved !== true || riskApproval.userId !== scope.userId ||
          riskApproval.accountRef !== scope.accountRef || riskApproval.accountMode !== "REAL" ||
          riskApproval.broker !== brokerCode || riskApproval.symbol !== order.symbol ||
          riskApproval.side !== order.side || riskApproval.orderType !== order.orderType ||
          riskApproval.volume !== order.volume || riskApproval.stopLoss !== order.stopLoss ||
          riskApproval.takeProfit !== order.takeProfit || riskApproval.instrumentVerified !== true ||
          riskApproval.marginAvailable !== true || riskApproval.dailyLossClear !== true ||
          (order.orderType === "MARKET" &&
            (riskApproval.quoteVerified !== true || riskApproval.expectedPrice !== order.expectedPrice ||
             riskApproval.quoteAsOf !== order.quoteAsOf)) ||
          (order.orderType !== "MARKET" && riskApproval.entryPrice !== order.entryPrice) ||
          !validNumber(riskApproval.maxLossUsd) || !Number.isFinite(riskApproval.maxRiskPct) ||
          riskApproval.maxRiskPct <= 0 || riskApproval.maxRiskPct > 2 ||
          !Number.isFinite(Date.parse(riskApproval.expiresAt)) ||
          Date.parse(riskApproval.expiresAt) <= nowMs ||
          Date.parse(riskApproval.expiresAt) - nowMs > 60 * 1000) {
        throw new Error("REAL order lacks a current server-approved instrument, sizing and risk assessment.");
      }
      const result = await request("/v1/accounts/" + encodeURIComponent(scope.accountRef) + "/orders", {
        method: "POST", idempotencyKey,
        body: {
          accountMode: "REAL", clientOrderId: order.clientOrderId, symbol: order.symbol,
          side: order.side, orderType: order.orderType, volume: order.volume,
          ...(order.orderType === "MARKET" ? {} : { entryPrice: order.entryPrice }),
          stopLoss: order.stopLoss, takeProfit: order.takeProfit,
          ...(order.orderType === "MARKET" ? { expectedPrice: order.expectedPrice, quoteAsOf: order.quoteAsOf } : {}),
          riskApproval: {
            maxLossUsd: riskApproval.maxLossUsd,
            maxRiskPct: riskApproval.maxRiskPct,
            instrumentVerified: true,
            marginAvailable: true,
            dailyLossClear: true,
            ...(order.orderType === "MARKET" ? {
              quoteVerified: true, expectedPrice: order.expectedPrice, quoteAsOf: order.quoteAsOf
            } : {}),
            expiresAt: riskApproval.expiresAt
          }
        }
      });
      if (result.accepted !== true || !validText(result.orderId) ||
          !["ACCEPTED", "PENDING", "FILLED"].includes(result.status) ||
          result.accountMode !== "REAL" || result.clientOrderId !== order.clientOrderId) {
        throw new Error("Broker gateway did not confirm the exact REAL order request; reconcile broker state before retrying.");
      }
      return Object.freeze({
        accepted: true, accountMode: "REAL", orderId: result.orderId,
        clientOrderId: order.clientOrderId, status: result.status,
        filledVolume: validNumber(result.filledVolume) ? result.filledVolume : 0,
        brokerDealId: validText(result.dealId) ? result.dealId : null
      });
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
          body: {
            accountMode: position.accountMode,
            expectedPositionId: position.id,
            expectedPositionSource: position.source,
            clientCloseId: idempotencyKey
          }
        });
      // A close response is actionable only when the gateway echoes the exact
      // account, position and idempotency identity. Ambiguous/mismatched
      // responses must be reconciled against broker state before any retry.
      if (result.accepted !== true || result.accountMode !== position.accountMode ||
          result.positionId !== position.id || result.clientCloseId !== idempotencyKey ||
          !["CLOSED", "PENDING", "REJECTED"].includes(result.status) ||
          (result.closed === true && result.status !== "CLOSED")) {
        throw new Error("Broker gateway did not confirm the exact close request; reconcile broker state before retrying.");
      }
      return {
        closed: result.closed === true && result.status === "CLOSED",
        status: result.status,
        brokerDealId: result.dealId ? String(result.dealId) : null
      };
    }
  };
}
