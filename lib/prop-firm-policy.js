const MODES = new Set(["DEMO", "REAL"]);
const LOSS_BASES = new Set(["START_OF_DAY_BALANCE", "START_OF_DAY_EQUITY"]);
const OVERALL_BASES = new Set(["INITIAL_BALANCE", "HIGH_WATER_EQUITY"]);
const STRATEGIES = new Set(["STANDARD", "SCALPING"]);
const finite = value => typeof value === "number" && Number.isFinite(value);
const pct = value => finite(value) && value > 0 && value <= 100;

/**
 * Normalize a prop-firm rule set transcribed from the firm's current agreement.
 * No firm-specific limits are assumed. Unknown/missing limits stay restrictive.
 */
export function normalizePropFirmPolicy(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, reason: "INVALID_POLICY" };
  }
  const firmName = typeof input.firmName === "string" ? input.firmName.trim() : "";
  const accountMode = typeof input.accountMode === "string" ? input.accountMode.trim().toUpperCase() : "";
  const dailyLossBasis = String(input.dailyLossBasis || "").trim().toUpperCase();
  const overallLossBasis = String(input.overallLossBasis || "").trim().toUpperCase();
  if (firmName.length < 2 || firmName.length > 80 || !MODES.has(accountMode) ||
      !pct(input.maxDailyLossPct) || !pct(input.maxOverallLossPct) ||
      !pct(input.maxRiskPerTradePct) || !pct(input.maxTotalOpenRiskPct) ||
      !LOSS_BASES.has(dailyLossBasis) || !OVERALL_BASES.has(overallLossBasis)) {
    return { ok: false, reason: "INCOMPLETE_OR_INVALID_RISK_RULES" };
  }
  if (input.maxRiskPerTradePct > input.maxDailyLossPct ||
      input.maxTotalOpenRiskPct > input.maxOverallLossPct) {
    return { ok: false, reason: "RISK_LIMITS_INCONSISTENT" };
  }
  if (!Number.isSafeInteger(input.maxOpenPositions) || input.maxOpenPositions < 1 || input.maxOpenPositions > 100) {
    return { ok: false, reason: "INVALID_POSITION_LIMIT" };
  }
  for (const key of ["allowEAs", "allowScalping", "allowNewsTrading", "allowWeekendHolding"]) {
    if (typeof input[key] !== "boolean") return { ok: false, reason: "MISSING_PERMISSION_" + key.toUpperCase() };
  }
  return {
    ok: true,
    policy: Object.freeze({
      firmName, accountMode, maxDailyLossPct: input.maxDailyLossPct,
      maxOverallLossPct: input.maxOverallLossPct, maxRiskPerTradePct: input.maxRiskPerTradePct,
      maxTotalOpenRiskPct: input.maxTotalOpenRiskPct, dailyLossBasis, overallLossBasis,
      maxOpenPositions: input.maxOpenPositions, allowEAs: input.allowEAs,
      allowScalping: input.allowScalping, allowNewsTrading: input.allowNewsTrading,
      allowWeekendHolding: input.allowWeekendHolding,
      policyVersion: typeof input.policyVersion === "string" ? input.policyVersion.slice(0, 80) : "UNVERSIONED"
    })
  };
}

/**
 * Fail-closed pre-trade gate. Drawdown percentages and open risk must come from
 * a fresh, account-scoped server snapshot, never from browser-supplied values.
 * The snapshot timestamp is mandatory; stale or future-dated state is rejected.
 */
export function evaluatePropFirmTrade(policyInput, state, candidate, now = Date.now()) {
  const normalized = normalizePropFirmPolicy(policyInput);
  if (!normalized.ok) return { allowed: false, reasons: [normalized.reason] };
  const policy = normalized.policy;
  if (!finite(now) || !state || !candidate || state.accountMode !== policy.accountMode ||
      !finite(state.dailyDrawdownPct) || state.dailyDrawdownPct < 0 ||
      !finite(state.overallDrawdownPct) || state.overallDrawdownPct < 0 ||
      !finite(state.openRiskPct) || state.openRiskPct < 0 ||
      !Number.isSafeInteger(state.openPositions) || state.openPositions < 0 ||
      state.snapshotVerified !== true ||
      typeof state.asOf !== "string" || !Number.isFinite(Date.parse(state.asOf)) ||
      !Number.isSafeInteger(state.maxAgeMs) || state.maxAgeMs < 1 ||
      !finite(candidate.riskPct) || candidate.riskPct <= 0 ||
      !STRATEGIES.has(candidate.strategy) || typeof candidate.usesEA !== "boolean" ||
      typeof candidate.duringRestrictedNews !== "boolean" || typeof candidate.holdsOverWeekend !== "boolean") {
    return { allowed: false, reasons: ["UNVERIFIED_OR_INVALID_ACCOUNT_STATE"] };
  }
  const snapshotAgeMs = now - Date.parse(state.asOf);
  if (snapshotAgeMs < 0 || snapshotAgeMs > state.maxAgeMs) {
    return { allowed: false, reasons: ["STALE_ACCOUNT_SNAPSHOT"], snapshotAgeMs };
  }
  const reasons = [];
  if (state.dailyDrawdownPct + candidate.riskPct > policy.maxDailyLossPct) reasons.push("DAILY_LOSS_LIMIT");
  if (state.overallDrawdownPct + candidate.riskPct > policy.maxOverallLossPct) reasons.push("OVERALL_DRAWDOWN_LIMIT");
  if (candidate.riskPct > policy.maxRiskPerTradePct) reasons.push("PER_TRADE_RISK_LIMIT");
  if (state.openRiskPct + candidate.riskPct > policy.maxTotalOpenRiskPct) reasons.push("TOTAL_OPEN_RISK_LIMIT");
  if (state.openPositions >= policy.maxOpenPositions) reasons.push("MAX_OPEN_POSITIONS");
  if (candidate.strategy === "SCALPING" && !policy.allowScalping) reasons.push("SCALPING_NOT_PERMITTED");
  if (candidate.usesEA === true && !policy.allowEAs) reasons.push("EA_NOT_PERMITTED");
  if (candidate.duringRestrictedNews === true && !policy.allowNewsTrading) reasons.push("NEWS_TRADING_NOT_PERMITTED");
  if (candidate.holdsOverWeekend === true && !policy.allowWeekendHolding) reasons.push("WEEKEND_HOLDING_NOT_PERMITTED");
  return { allowed: reasons.length === 0, reasons, policyVersion: policy.policyVersion, snapshotAgeMs };
}
