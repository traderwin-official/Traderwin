const finite = value => typeof value === "number" && Number.isFinite(value);
const validText = value => typeof value === "string" && value.trim().length > 0;

/**
 * Validate optional prop-firm drawdown/risk telemetry supplied by a trusted
 * broker bridge. This is distinct from ordinary position/P&L snapshots.
 * Missing telemetry is allowed for ordinary broker accounts; prop-firm
 * preflight explicitly rejects its absence.
 */
export function validatePropFirmRiskTelemetry(value, scope, now = Date.now()) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      !scope || !validText(scope.userId) || !validText(scope.broker) ||
      !validText(scope.accountRef) || !["DEMO", "REAL"].includes(scope.accountMode) ||
      value.verified !== true || value.userId !== scope.userId ||
      value.broker !== scope.broker || value.accountRef !== scope.accountRef ||
      value.accountMode !== scope.accountMode ||
      !finite(value.dailyDrawdownPct) || value.dailyDrawdownPct < 0 || value.dailyDrawdownPct > 100 ||
      !finite(value.overallDrawdownPct) || value.overallDrawdownPct < 0 || value.overallDrawdownPct > 100 ||
      !finite(value.openRiskPct) || value.openRiskPct < 0 || value.openRiskPct > 100 ||
      !Number.isSafeInteger(value.openPositions) || value.openPositions < 0 ||
      !validText(value.asOf) || !Number.isFinite(Date.parse(value.asOf)) ||
      !Number.isSafeInteger(value.maxAgeMs) || value.maxAgeMs < 1 || value.maxAgeMs > 60_000) {
    return { ok: false, reason: "INVALID_PROP_FIRM_RISK_TELEMETRY" };
  }
  const ageMs = now - Date.parse(value.asOf);
  if (!finite(now) || ageMs < 0 || ageMs > value.maxAgeMs) {
    return { ok: false, reason: "STALE_PROP_FIRM_RISK_TELEMETRY", ageMs };
  }
  return {
    ok: true,
    telemetry: Object.freeze({
      verified: true,
      userId: value.userId,
      broker: value.broker,
      accountRef: value.accountRef,
      accountMode: value.accountMode,
      dailyDrawdownPct: value.dailyDrawdownPct,
      overallDrawdownPct: value.overallDrawdownPct,
      openRiskPct: value.openRiskPct,
      openPositions: value.openPositions,
      asOf: value.asOf,
      maxAgeMs: value.maxAgeMs
    }),
    ageMs
  };
}
