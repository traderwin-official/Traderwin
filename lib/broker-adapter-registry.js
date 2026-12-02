const VALID_MODES = new Set(["DEMO", "REAL"]);
const VALID_STATES = new Set(["DENIED", "REVIEW_REQUIRED", "DEMO_ONLY", "APPROVED"]);
const VALID_METHODS = new Set(["OFFICIAL_API", "OFFICIAL_SDK", "MT5_EA", "FIX"]);

const listHas = (value, item) => Array.isArray(value) && value.includes(item);
const validHttpsUrl = value => {
  try { return new URL(value).protocol === "https:"; } catch { return false; }
};

/**
 * Fail-closed broker permission gate. This evaluates a server-owned approval
 * record; it does not discover permissions or make a broker connection.
 */
export function evaluateBrokerCapability({
  approval,
  capability,
  accountMode,
  jurisdiction,
  instrument,
  orderType,
  now = Date.now()
} = {}) {
  const deny = reason => ({ allowed: false, reason });
  if (!approval || typeof approval !== "object") return deny("BROKER_APPROVAL_MISSING");
  if (!VALID_STATES.has(approval.status)) return deny("BROKER_APPROVAL_INVALID");
  if (approval.status === "DENIED") return deny("BROKER_DENIED");
  if (approval.status === "REVIEW_REQUIRED") return deny("BROKER_REVIEW_REQUIRED");
  if (!VALID_METHODS.has(approval.integrationMethod)) return deny("BROKER_METHOD_NOT_APPROVED");
  if (!validHttpsUrl(approval.termsUrl) || !validHttpsUrl(approval.apiDocsUrl)) {
    return deny("BROKER_EVIDENCE_URLS_REQUIRED");
  }
  if (!Number.isFinite(Date.parse(approval.reviewedAt)) ||
      Date.parse(approval.reviewedAt) > now ||
      !Number.isFinite(Date.parse(approval.expiresAt)) ||
      Date.parse(approval.expiresAt) <= now) return deny("BROKER_APPROVAL_EXPIRED");
  if (approval.automatedTradingAllowed !== true ||
      approval.thirdPartyAutomationAllowed !== true) {
    return deny("BROKER_AUTOMATION_NOT_PERMITTED");
  }
  if (!VALID_MODES.has(accountMode)) return deny("ACCOUNT_MODE_INVALID");
  if (accountMode === "REAL" &&
      (approval.status !== "APPROVED" || approval.realExecutionAllowed !== true)) {
    return deny("BROKER_REAL_NOT_APPROVED");
  }
  if (accountMode === "DEMO" &&
      !["APPROVED", "DEMO_ONLY"].includes(approval.status)) {
    return deny("BROKER_DEMO_NOT_APPROVED");
  }
  if (typeof jurisdiction !== "string" || !listHas(approval.jurisdictions, jurisdiction)) {
    return deny("BROKER_JURISDICTION_NOT_APPROVED");
  }
  if (typeof capability !== "string" || !listHas(approval.capabilities, capability)) {
    return deny("BROKER_CAPABILITY_NOT_SUPPORTED");
  }
  if (typeof instrument !== "string" || !listHas(approval.instruments, instrument)) {
    return deny("BROKER_INSTRUMENT_NOT_APPROVED");
  }
  if (typeof orderType !== "string" || !listHas(approval.orderTypes, orderType)) {
    return deny("BROKER_ORDER_TYPE_NOT_APPROVED");
  }
  return {
    allowed: true,
    reason: "BROKER_CAPABILITY_APPROVED",
    providerId: approval.providerId,
    integrationMethod: approval.integrationMethod,
    approvalStatus: approval.status,
    expiresAt: approval.expiresAt
  };
}
