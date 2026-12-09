import { evaluatePropFirmTrade } from "./prop-firm-policy.js";

const finite = value => typeof value === "number" && Number.isFinite(value);
const validText = value => typeof value === "string" && value.trim().length > 0;

/**
 * Server-only bridge from the configured broker registry to the prop-firm
 * policy gate. It requires the bridge to return explicit, account-bound
 * risk calculations; missing metrics never fall back to browser input.
 */
export async function preflightPropFirmOrder({
  brokerRegistry, scope, policy, candidate, realAuthorization = null, now = Date.now()
} = {}) {
  if (!brokerRegistry || typeof brokerRegistry.get !== "function" ||
      !scope || !validText(scope.userId) || !validText(scope.broker) ||
      !validText(scope.accountRef) || !validText(scope.firmName) ||
      !["DEMO", "REAL"].includes(scope.accountMode) || !finite(now)) {
    return { allowed: false, reasons: ["INVALID_PROP_FIRM_ACCOUNT_SCOPE"] };
  }
  if (String(policy?.firmName || "").trim() !== scope.firmName.trim() ||
      policy?.accountMode !== scope.accountMode) {
    return { allowed: false, reasons: ["PROP_FIRM_POLICY_ACCOUNT_MISMATCH"] };
  }
  const adapter = brokerRegistry.get(scope.broker);
  if (!adapter || typeof adapter.loadSnapshot !== "function") {
    return { allowed: false, reasons: ["BROKER_ADAPTER_NOT_CONFIGURED"] };
  }

  let snapshot;
  try {
    snapshot = await adapter.loadSnapshot({
      userId: scope.userId,
      broker: scope.broker,
      accountRef: scope.accountRef,
      accountMode: scope.accountMode
    }, { realAuthorization });
  } catch {
    return { allowed: false, reasons: ["BROKER_ACCOUNT_SNAPSHOT_UNAVAILABLE"] };
  }

  // Re-check adapter output at this boundary as well: custom adapters must
  // not be able to smuggle risk telemetry from a different account into the gate.
  if (!snapshot || snapshot.connected !== true ||
      snapshot.userId !== scope.userId || snapshot.broker !== scope.broker ||
      snapshot.accountRef !== scope.accountRef || snapshot.accountMode !== scope.accountMode) {
    return { allowed: false, reasons: ["BROKER_SNAPSHOT_ACCOUNT_IDENTITY_MISMATCH"] };
  }
  const risk = snapshot.propFirmRisk;
  if (!risk || risk.verified !== true ||
      risk.userId !== scope.userId || risk.broker !== scope.broker ||
      risk.accountRef !== scope.accountRef ||
      risk.accountMode !== scope.accountMode ||
      !finite(risk.dailyDrawdownPct) || risk.dailyDrawdownPct < 0 || risk.dailyDrawdownPct > 100 ||
      !finite(risk.overallDrawdownPct) || risk.overallDrawdownPct < 0 || risk.overallDrawdownPct > 100 ||
      !finite(risk.openRiskPct) || risk.openRiskPct < 0 || risk.openRiskPct > 100 ||
      !Number.isSafeInteger(risk.openPositions) || risk.openPositions < 0 ||
      typeof risk.asOf !== "string" || !Number.isFinite(Date.parse(risk.asOf)) ||
      !Number.isSafeInteger(risk.maxAgeMs) || risk.maxAgeMs < 1 || risk.maxAgeMs > 60_000) {
    return { allowed: false, reasons: ["UNVERIFIED_PROP_FIRM_RISK_SNAPSHOT"] };
  }

  return evaluatePropFirmTrade(policy, {
    accountMode: scope.accountMode,
    dailyDrawdownPct: risk.dailyDrawdownPct,
    overallDrawdownPct: risk.overallDrawdownPct,
    openRiskPct: risk.openRiskPct,
    openPositions: risk.openPositions,
    snapshotVerified: true,
    asOf: risk.asOf,
    maxAgeMs: risk.maxAgeMs
  }, candidate, now);
}
