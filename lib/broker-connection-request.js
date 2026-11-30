const validText = value => typeof value === "string" && value.trim().length > 0;

const ALLOWED_FIELDS = new Set(["brokerBrand", "transport", "accountMode", "serverName"]);

/**
 * Normalize a member's broker setup request without accepting credentials.
 * A request is not a verified connection and cannot authorize trading.
 */
export function normalizeBrokerConnectionRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, reason: "INVALID_REQUEST" };
  }
  if (Object.keys(input).some(key => !ALLOWED_FIELDS.has(key))) {
    return { ok: false, reason: "UNSUPPORTED_FIELDS_NO_CREDENTIALS" };
  }

  const brokerBrand = typeof input.brokerBrand === "string" ? input.brokerBrand.trim() : "";
  const transport = typeof input.transport === "string" ? input.transport.trim().toUpperCase() : "";
  const accountMode = typeof input.accountMode === "string" ? input.accountMode.trim().toUpperCase() : "";
  const serverName = typeof input.serverName === "string" ? input.serverName.trim() : "";

  if (brokerBrand.length < 2 || brokerBrand.length > 80 ||
      !/^[A-Za-z0-9][A-Za-z0-9 .&'()+-]*$/.test(brokerBrand)) {
    return { ok: false, reason: "INVALID_BROKER_BRAND" };
  }
  if (!["MT4", "MT5", "API", "FIX"].includes(transport)) {
    return { ok: false, reason: "UNSUPPORTED_TRANSPORT" };
  }
  if (!["DEMO", "REAL"].includes(accountMode)) {
    return { ok: false, reason: "INVALID_ACCOUNT_MODE" };
  }
  if (serverName.length > 120 ||
      (serverName && !/^[A-Za-z0-9][A-Za-z0-9 ._()/-]*$/.test(serverName))) {
    return { ok: false, reason: "INVALID_BROKER_SERVER" };
  }

  let stem = brokerBrand.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!stem || !/^[A-Z]/.test(stem)) stem = "BROKER_" + stem;
  stem = stem.slice(0, 26).replace(/_+$/g, "");
  const adapterCode = stem + "_" + transport;
  if (!/^[A-Z][A-Z0-9_]{1,31}$/.test(adapterCode)) {
    return { ok: false, reason: "INVALID_ADAPTER_CODE" };
  }

  return {
    ok: true,
    request: Object.freeze({
      brokerBrand,
      adapterCode,
      transport,
      accountMode,
      serverName
    })
  };
}
