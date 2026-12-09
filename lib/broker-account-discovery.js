const validText = value => typeof value === "string" && value.trim().length > 0;
const ACCOUNT_MODES = new Set(["DEMO", "REAL"]);
const BROKER_CODE = /^[A-Z][A-Z0-9_]{1,31}$/;

export function normalizeBrokerAccountDiscoveryRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some(key => !["brokerCode", "accountMode"].includes(key))) {
    return { ok: false, reason: "INVALID_FIELDS" };
  }
  const brokerCode = typeof input.brokerCode === "string" ? input.brokerCode.trim().toUpperCase() : "";
  const accountMode = typeof input.accountMode === "string" ? input.accountMode.trim().toUpperCase() : "";
  if (!BROKER_CODE.test(brokerCode)) return { ok: false, reason: "INVALID_BROKER_CODE" };
  if (!ACCOUNT_MODES.has(accountMode)) return { ok: false, reason: "INVALID_ACCOUNT_MODE" };
  return { ok: true, request: Object.freeze({ brokerCode, accountMode }) };
}

export function validateDiscoveredBrokerAccounts(accounts, { brokerCode, accountMode } = {}) {
  if (!Array.isArray(accounts) || accounts.length > 50 ||
      !BROKER_CODE.test(brokerCode || "") || !ACCOUNT_MODES.has(accountMode)) {
    return { ok: false, reason: "INVALID_DISCOVERY_RESULT" };
  }
  const seen = new Set();
  const safeAccounts = [];
  for (const account of accounts) {
    if (!account || account.broker !== brokerCode || account.accountMode !== accountMode ||
        account.connected !== true || !validText(account.accountRef) || account.accountRef.length > 160 ||
        !validText(account.serverName) || account.serverName.length > 120 ||
        !/^[A-Z]{3}$/.test(account.currency || "") || seen.has(account.accountRef)) {
      return { ok: false, reason: "UNVERIFIED_OR_DUPLICATE_ACCOUNT" };
    }
    seen.add(account.accountRef);
    safeAccounts.push(Object.freeze({
      broker: brokerCode,
      accountRef: account.accountRef,
      accountMode,
      serverName: account.serverName,
      currency: account.currency,
      connected: true
    }));
  }
  return { ok: true, accounts: Object.freeze(safeAccounts) };
}
