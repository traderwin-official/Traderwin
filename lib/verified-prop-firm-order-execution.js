import { preflightVerifiedPropFirmOrder } from "./verified-prop-firm-order-preflight.js";

const validText = value => typeof value === "string" && value.trim().length > 0;

/**
 * Server-only REAL order orchestration for a reviewer-verified prop-firm
 * account. Dependencies must be created by trusted server code (service-role
 * DB, registry, persisted authorization, kill-switch and risk service).
 *
 * This helper deliberately does not expose an HTTP endpoint or accept a
 * browser-provided policy/riskApproval. It is the single reusable sequence
 * an eventual execution route must call immediately before broker submission.
 */
export async function executeVerifiedPropFirmRealOrder({
  db, brokerRegistry, scope, order, candidate, realAuthorization,
  liveActionConfirmed = false, killSwitchActive = null,
  idempotencyKey, buildRiskApproval, now = Date.now()
} = {}) {
  if (!db || typeof db.from !== "function" ||
      !brokerRegistry || typeof brokerRegistry.get !== "function" ||
      !scope || scope.accountMode !== "REAL" || !validText(scope.userId) ||
      !validText(scope.broker) || !validText(scope.accountRef) ||
      !validText(scope.firmName) || !validText(scope.programName) ||
      !validText(scope.accountStage) ||
      !order || order.accountMode !== "REAL" || order.userId !== scope.userId ||
      order.broker !== scope.broker || order.accountRef !== scope.accountRef ||
      !validText(order.symbol) || !["BUY", "SELL"].includes(order.side) ||
      !["MARKET", "LIMIT", "STOP"].includes(order.orderType) ||
      !validText(order.clientOrderId) || !validText(idempotencyKey) ||
      typeof buildRiskApproval !== "function" || !Number.isFinite(now)) {
    return { accepted: false, reasons: ["INVALID_TRUSTED_ORDER_EXECUTION_INPUT"] };
  }
  if (liveActionConfirmed !== true || killSwitchActive !== false ||
      !realAuthorization || realAuthorization.userId !== scope.userId ||
      realAuthorization.broker !== scope.broker ||
      realAuthorization.accountRef !== scope.accountRef ||
      !Number.isFinite(Date.parse(realAuthorization.expiresAt)) ||
      Date.parse(realAuthorization.expiresAt) <= now ||
      Date.parse(realAuthorization.expiresAt) - now > 15 * 60 * 1000) {
    return { accepted: false, reasons: ["REAL_EXECUTION_AUTHORIZATION_REQUIRED"] };
  }

  const adapter = brokerRegistry.get(scope.broker);
  if (!adapter || typeof adapter.placeRealOrder !== "function") {
    return { accepted: false, reasons: ["BROKER_REAL_ORDER_TRANSPORT_NOT_CONFIGURED"] };
  }

  const policyDecision = await preflightVerifiedPropFirmOrder({
    db, brokerRegistry, scope, candidate, realAuthorization, now
  });
  if (policyDecision.allowed !== true) {
    return { accepted: false, reasons: policyDecision.reasons || ["PROP_FIRM_POLICY_BLOCKED"] };
  }

  // Risk approval is produced by a trusted server-side risk service only
  // after the verified prop-firm preflight succeeds. It is never caller JSON.
  let riskApproval;
  try {
    riskApproval = await buildRiskApproval({ scope, order, now });
  } catch {
    return { accepted: false, reasons: ["SERVER_RISK_APPROVAL_FAILED"] };
  }
  if (!riskApproval || riskApproval.approved !== true ||
      riskApproval.userId !== scope.userId || riskApproval.broker !== scope.broker ||
      riskApproval.accountRef !== scope.accountRef || riskApproval.accountMode !== "REAL" ||
      riskApproval.symbol !== order.symbol || riskApproval.side !== order.side ||
      riskApproval.orderType !== order.orderType) {
    return { accepted: false, reasons: ["SERVER_RISK_APPROVAL_INVALID"] };
  }

  try {
    const result = await adapter.placeRealOrder(order, {
      scope, idempotencyKey, realAuthorization, liveActionConfirmed,
      killSwitchActive, riskApproval
    });
    return { ...result, propFirmPolicyVersion: policyDecision.policyVersion };
  } catch {
    return { accepted: false, reasons: ["BROKER_ORDER_SUBMISSION_FAILED_RECONCILE_BEFORE_RETRY"] };
  }
}
