const VALID_MODES = new Set(["DEMO", "REAL"]);
const VALID_STATES = new Set(["DENIED", "REVIEW_REQUIRED", "DEMO_ONLY", "APPROVED"]);
const VALID_METHODS = new Set(["OFFICIAL_API", "OFFICIAL_WEBSOCKET", "OFFICIAL_SDK", "MT5_EA", "FIX"]);
const listHas = (value, item) => Array.isArray(value) && value.includes(item);

const validHttpsUrl = value => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
};

/** Convert one server-fetched broker_provider_approvals row to the gate contract. */
export function normalizeBrokerApprovalRecord(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  if (!("provider_id" in row) && !("approval_status" in row)) return row;
  return {
    providerId: row.provider_id,
    apiProduct: row.api_product,
    status: row.approval_status,
    integrationMethod: row.integration_method,
    termsUrl: row.terms_url,
    apiDocsUrl: row.api_docs_url,
    reviewedAt: row.reviewed_at,
    expiresAt: row.expires_at,
    evidenceSha256: row.evidence_sha256,
    reviewedBy: row.reviewed_by,
    automatedTradingAllowed: row.automated_trading_allowed,
    thirdPartyAutomationAllowed: row.third_party_automation_allowed,
    realExecutionAllowed: row.real_execution_allowed,
    accountModes: row.account_modes,
    jurisdictions: [row.jurisdiction],
    capabilities: row.capabilities,
    instruments: row.instruments,
    orderTypes: row.order_types
  };
}

/**
 * Fail-closed broker permission gate. Approval records must be loaded by
 * trusted server code; this function never discovers permissions or connects.
 */
export function evaluateBrokerCapability({
  approval: approvalInput,
  capability,
  accountMode,
  jurisdiction,
  instrument,
  orderType,
  realExecutionAuthorized = false,
  platformRealExecutionEnabled = false,
  now = Date.now()
} = {}) {
  const deny = reason => ({ allowed: false, reason });
  if (!approvalInput || typeof approvalInput !== "object") return deny("BROKER_APPROVAL_MISSING");
  const approval = normalizeBrokerApprovalRecord(approvalInput);
  if (!approval || !VALID_STATES.has(approval.status)) return deny("BROKER_APPROVAL_INVALID");
  if (approval.status === "DENIED") return deny("BROKER_DENIED");
  if (approval.status === "REVIEW_REQUIRED") return deny("BROKER_REVIEW_REQUIRED");
  if (typeof approval.providerId !== "string" || !/^[a-z0-9][a-z0-9._-]{1,79}$/.test(approval.providerId) ||
      typeof approval.apiProduct !== "string" || approval.apiProduct.trim().length < 2) {
    return deny("BROKER_PROVIDER_IDENTITY_INVALID");
  }
  if (!VALID_METHODS.has(approval.integrationMethod)) return deny("BROKER_METHOD_NOT_APPROVED");
  if (!validHttpsUrl(approval.termsUrl) || !validHttpsUrl(approval.apiDocsUrl)) {
    return deny("BROKER_EVIDENCE_URLS_REQUIRED");
  }
  if (!Number.isFinite(now) ||
      !Number.isFinite(Date.parse(approval.reviewedAt)) ||
      Date.parse(approval.reviewedAt) > now ||
      !Number.isFinite(Date.parse(approval.expiresAt)) ||
      Date.parse(approval.expiresAt) <= now ||
      typeof approval.evidenceSha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(approval.evidenceSha256) ||
      typeof approval.reviewedBy !== "string" || !approval.reviewedBy.trim()) {
    return deny("BROKER_APPROVAL_EXPIRED");
  }
  if (approval.automatedTradingAllowed !== true ||
      approval.thirdPartyAutomationAllowed !== true) {
    return deny("BROKER_AUTOMATION_NOT_PERMITTED");
  }
  if (!VALID_MODES.has(accountMode)) return deny("ACCOUNT_MODE_INVALID");
  if (!listHas(approval.accountModes, accountMode)) return deny("BROKER_ACCOUNT_MODE_NOT_APPROVED");
  if (accountMode === "REAL" &&
      (approval.status !== "APPROVED" || approval.realExecutionAllowed !== true)) {
    return deny("BROKER_REAL_NOT_APPROVED");
  }
  if (accountMode === "REAL" && realExecutionAuthorized !== true) {
    return deny("USER_REAL_AUTHORIZATION_REQUIRED");
  }
  if (accountMode === "REAL" && platformRealExecutionEnabled !== true) {
    return deny("PLATFORM_REAL_RELEASE_LOCKED");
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
  if (instrument !== null && instrument !== undefined &&
      (typeof instrument !== "string" || !listHas(approval.instruments, instrument))) {
    return deny("BROKER_INSTRUMENT_NOT_APPROVED");
  }
  if (orderType !== null && orderType !== undefined &&
      (typeof orderType !== "string" || !listHas(approval.orderTypes, orderType))) {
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
