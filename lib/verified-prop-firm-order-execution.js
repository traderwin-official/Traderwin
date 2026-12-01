import { preflightVerifiedPropFirmOrder } from "./verified-prop-firm-order-preflight.js";
import { validateRealAuthorization } from "./real-account-authorization.js";

const validText = value => typeof value === "string" && value.trim().length > 0;
const finitePositive = value => typeof value === "number" && Number.isFinite(value) && value > 0;

/**
 * Server-only REAL order orchestration for a reviewer-verified prop-firm
 * account. Dependencies must be created by trusted server code (service-role
 * DB, registry, persisted authorization, kill-switch and risk service).
 *
 * This deliberately is not an HTTP endpoint and never accepts browser-supplied
 * policy, kill-switch state, or risk approval as trusted evidence.
 */
export async function executeVerifiedPropFirmRealOrder({
  db, brokerRegistry, scope, order, candidate, realAuthorization,
  liveActionConfirmed = false, killSwitchActive = null,
  idempotencyKey, buildRiskApproval, loadCurrentExecutionGuards, now = Date.now()
} = {}) {
  if (!db || typeof db.from !== "function" ||
      !brokerRegistry || typeof brokerRegistry.get !== "function" ||
      !scope || scope.accountMode !== "REAL" || !validText(scope.userId) ||
      !validText(scope.broker) || !validText(scope.accountRef) ||
      !validText(scope.firmName) || !validText(scope.programName) ||
      !validText(scope.accountStage) ||
      !order || order.accountMode !== "REAL" || order.userId !== scope.userId ||
      order.broker !== scope.broker || order.accountRef !== scope.accountRef ||
      !validText(order.symbol) || order.symbol.length > 64 ||
      !["BUY", "SELL"].includes(order.side) ||
      !["MARKET", "LIMIT", "STOP"].includes(order.orderType) ||
      !finitePositive(order.volume) || !finitePositive(order.stopLoss) ||
      !finitePositive(order.takeProfit) || !validText(order.clientOrderId) ||
      order.clientOrderId.length > 120 || !validText(idempotencyKey) ||
      idempotencyKey.length > 200 || typeof buildRiskApproval !== "function" ||
      typeof loadCurrentExecutionGuards !== "function" || !Number.isFinite(now)) {
    return { accepted: false, reasons: ["INVALID_TRUSTED_ORDER_EXECUTION_INPUT"] };
  }
  if (order.orderType === "MARKET") {
    const quoteTime = Date.parse(order.quoteAsOf || "");
    if (!finitePositive(order.expectedPrice) || !Number.isFinite(quoteTime) ||
        quoteTime > now || now - quoteTime > 5000) {
      return { accepted: false, reasons: ["MARKET_QUOTE_STALE_OR_INVALID"] };
    }
  } else if (!finitePositive(order.entryPrice)) {
    return { accepted: false, reasons: ["PENDING_ORDER_ENTRY_INVALID"] };
  }
  const entry = order.orderType === "MARKET" ? order.expectedPrice : order.entryPrice;
  if ((order.side === "BUY" && !(order.stopLoss < entry && order.takeProfit > entry)) ||
      (order.side === "SELL" && !(order.stopLoss > entry && order.takeProfit < entry))) {
    return { accepted: false, reasons: ["ORDER_PROTECTION_PRICES_INVALID"] };
  }
  const authorizationCheck = validateRealAuthorization(realAuthorization, scope, now);
  if (liveActionConfirmed !== true || killSwitchActive !== false || !authorizationCheck.ok) {
    return { accepted: false, reasons: ["REAL_EXECUTION_AUTHORIZATION_REQUIRED"] };
  }

  const adapter = brokerRegistry.get(scope.broker);
  const capabilities = typeof brokerRegistry.getCapabilities === "function"
    ? brokerRegistry.getCapabilities(scope.broker) : adapter?.capabilities;
  if (!adapter || typeof adapter.placeRealOrder !== "function" ||
      capabilities?.openReal !== true) {
    return { accepted: false, reasons: ["BROKER_REAL_ORDER_TRANSPORT_NOT_CONFIGURED"] };
  }

  const policyDecision = await preflightVerifiedPropFirmOrder({
    db, brokerRegistry, scope, candidate, realAuthorization, now
  });
  if (policyDecision.allowed !== true) {
    return { accepted: false, reasons: policyDecision.reasons || ["PROP_FIRM_POLICY_BLOCKED"] };
  }

  let riskApproval;
  try {
    riskApproval = await buildRiskApproval({ scope, order, now });
  } catch {
    return { accepted: false, reasons: ["SERVER_RISK_APPROVAL_FAILED"] };
  }
  const approvalMatches = riskApproval && riskApproval.approved === true &&
    riskApproval.userId === scope.userId && riskApproval.broker === scope.broker &&
    riskApproval.accountRef === scope.accountRef && riskApproval.accountMode === "REAL" &&
    riskApproval.symbol === order.symbol && riskApproval.side === order.side &&
    riskApproval.orderType === order.orderType && riskApproval.volume === order.volume &&
    riskApproval.stopLoss === order.stopLoss && riskApproval.takeProfit === order.takeProfit &&
    riskApproval.instrumentVerified === true && riskApproval.marginAvailable === true &&
    riskApproval.dailyLossClear === true && finitePositive(riskApproval.maxLossUsd) &&
    typeof riskApproval.maxRiskPct === "number" && Number.isFinite(riskApproval.maxRiskPct) &&
    riskApproval.maxRiskPct > 0 && riskApproval.maxRiskPct <= 2 &&
    Number.isFinite(Date.parse(riskApproval.expiresAt || "")) &&
    Date.parse(riskApproval.expiresAt) > now &&
    Date.parse(riskApproval.expiresAt) - now <= 60_000 &&
    (order.orderType === "MARKET"
      ? riskApproval.quoteVerified === true &&
        riskApproval.expectedPrice === order.expectedPrice &&
        riskApproval.quoteAsOf === order.quoteAsOf
      : riskApproval.entryPrice === order.entryPrice);
  if (!approvalMatches) {
    return { accepted: false, reasons: ["SERVER_RISK_APPROVAL_INVALID"] };
  }

  // Reload mutable prerequisites after all earlier asynchronous checks. The
  // trusted loader must read the persisted authorization, current entitlement,
  // verified broker connection/valuation and account kill switch from the
  // server database immediately before the broker call.
  let guards;
  try {
    guards = await loadCurrentExecutionGuards({ scope, now: Date.now() });
  } catch {
    return { accepted: false, reasons: ["REAL_EXECUTION_GUARDS_UNAVAILABLE"] };
  }
  const finalAuthorization = guards?.realAuthorization;
  const finalAuthorizationCheck = validateRealAuthorization(finalAuthorization, scope, Date.now());
  if (guards?.subscriptionActive !== true || guards?.connectionVerified !== true ||
      guards?.liveValuationVerified !== true || guards?.killSwitchActive !== false ||
      !finalAuthorizationCheck.ok) {
    return { accepted: false, reasons: ["REAL_EXECUTION_GUARDS_CHANGED_OR_UNAVAILABLE"] };
  }

  try {
    const result = await adapter.placeRealOrder(order, {
      scope, idempotencyKey, realAuthorization: finalAuthorization, liveActionConfirmed,
      killSwitchActive: guards.killSwitchActive, riskApproval
    });
    if (!result || result.accepted !== true || result.accountMode !== "REAL" ||
        result.clientOrderId !== order.clientOrderId || !validText(result.orderId) ||
        !["ACCEPTED", "PENDING", "FILLED"].includes(result.status)) {
      return { accepted: false, reasons: ["BROKER_ORDER_RESULT_UNVERIFIED_RECONCILE_BEFORE_RETRY"] };
    }
    return { ...result, propFirmPolicyVersion: policyDecision.policyVersion };
  } catch {
    return { accepted: false, reasons: ["BROKER_ORDER_SUBMISSION_FAILED_RECONCILE_BEFORE_RETRY"] };
  }
}
