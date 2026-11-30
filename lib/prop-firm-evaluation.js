const finite = value => typeof value === "number" && Number.isFinite(value);
const pct = value => finite(value) && value > 0 && value <= 100;

/**
 * Normalize an explicitly reviewed challenge rulebook.
 * Values are supplied by an operator from the exact program terms; no defaults.
 */
export function normalizeEvaluationRules(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, reason: "INVALID_RULEBOOK" };
  const ruleVersion = typeof input.ruleVersion === "string" ? input.ruleVersion.trim() : "";
  const currency = typeof input.currency === "string" ? input.currency.trim().toUpperCase() : "";
  const profitTargetBasis = String(input.profitTargetBasis || "").trim().toUpperCase();
  const dailyLossBasis = String(input.dailyLossBasis || "").trim().toUpperCase();
  const overallLossBasis = String(input.overallLossBasis || "").trim().toUpperCase();
  if (ruleVersion.length < 3 || ruleVersion.length > 80 ||
      !/^[A-Z]{3}$/.test(currency) ||
      !pct(input.profitTargetPct) || !pct(input.maxDailyLossPct) ||
      !pct(input.maxOverallLossPct) ||
      !["BALANCE", "EQUITY"].includes(profitTargetBasis) ||
      !["START_OF_DAY_BALANCE", "START_OF_DAY_EQUITY"].includes(dailyLossBasis) ||
      !["INITIAL_BALANCE", "HIGH_WATER_EQUITY"].includes(overallLossBasis) ||
      !Number.isSafeInteger(input.minimumTradingDays) || input.minimumTradingDays < 1 ||
      !Number.isSafeInteger(input.maximumTradingDays) || input.maximumTradingDays < input.minimumTradingDays ||
      !Number.isSafeInteger(input.maximumCalendarDays) || input.maximumCalendarDays < 1) {
    return { ok: false, reason: "INCOMPLETE_OR_INVALID_RULEBOOK" };
  }
  return {
    ok: true,
    rules: Object.freeze({
      ruleVersion, currency, profitTargetPct: input.profitTargetPct, profitTargetBasis,
      maxDailyLossPct: input.maxDailyLossPct, maxOverallLossPct: input.maxOverallLossPct,
      dailyLossBasis, overallLossBasis,
      minimumTradingDays: input.minimumTradingDays,
      maximumTradingDays: input.maximumTradingDays,
      maximumCalendarDays: input.maximumCalendarDays
    })
  };
}

/**
 * Evaluate a verified server-side challenge snapshot. This is deliberately a
 * pure decision function: persistence, order blocking and reviewer overrides
 * belong to trusted server orchestration and must be separately audited.
 */
export function evaluateChallenge(rulesInput, snapshot, now = Date.now()) {
  const normalized = normalizeEvaluationRules(rulesInput);
  if (!normalized.ok) return { status: "REVIEW_REQUIRED", reasons: [normalized.reason] };
  const rules = normalized.rules;
  if (!snapshot || snapshot.verified !== true ||
      !["ACTIVE", "PASSED", "FAILED", "EXPIRED"].includes(snapshot.accountStatus) ||
      snapshot.accountStatus !== "ACTIVE" ||
      !finite(snapshot.startingBalance) || snapshot.startingBalance <= 0 ||
      !finite(snapshot.currentBalance) || snapshot.currentBalance < 0 ||
      !finite(snapshot.currentEquity) || snapshot.currentEquity < 0 ||
      !finite(snapshot.dailyDrawdownPct) || snapshot.dailyDrawdownPct < 0 ||
      !finite(snapshot.overallDrawdownPct) || snapshot.overallDrawdownPct < 0 ||
      !Number.isSafeInteger(snapshot.tradingDays) || snapshot.tradingDays < 0 ||
      !Number.isSafeInteger(snapshot.calendarDaysElapsed) || snapshot.calendarDaysElapsed < 0 ||
      !finite(snapshot.highWaterEquity) || snapshot.highWaterEquity < snapshot.startingBalance ||
      typeof snapshot.asOf !== "string" || !Number.isFinite(Date.parse(snapshot.asOf)) ||
      !Number.isSafeInteger(snapshot.maxAgeMs) || snapshot.maxAgeMs < 1) {
    return { status: "REVIEW_REQUIRED", reasons: ["UNVERIFIED_OR_INVALID_CHALLENGE_SNAPSHOT"] };
  }
  if (!finite(now)) return { status: "REVIEW_REQUIRED", reasons: ["INVALID_EVALUATION_TIME"] };
  const age = now - Date.parse(snapshot.asOf);
  if (age < 0 || age > snapshot.maxAgeMs) return { status: "REVIEW_REQUIRED", reasons: ["STALE_CHALLENGE_SNAPSHOT"] };

  const targetValue = rules.profitTargetBasis === "EQUITY" ? snapshot.currentEquity : snapshot.currentBalance;
  const profitPct = ((targetValue - snapshot.startingBalance) / snapshot.startingBalance) * 100;
  const reasons = [];
  if (snapshot.dailyDrawdownPct >= rules.maxDailyLossPct) reasons.push("DAILY_LOSS_BREACH");
  if (snapshot.overallDrawdownPct >= rules.maxOverallLossPct) reasons.push("OVERALL_LOSS_BREACH");
  if (snapshot.tradingDays > rules.maximumTradingDays) reasons.push("MAXIMUM_TRADING_DAYS_EXCEEDED");
  if (snapshot.calendarDaysElapsed > rules.maximumCalendarDays) reasons.push("CHALLENGE_EXPIRED");

  if (reasons.length) return { status: "FAILED", reasons, profitPct, ruleVersion: rules.ruleVersion };
  if (profitPct >= rules.profitTargetPct && snapshot.tradingDays >= rules.minimumTradingDays) {
    return { status: "PASSED_PENDING_REVIEW", reasons: [], profitPct, ruleVersion: rules.ruleVersion };
  }
  if (snapshot.calendarDaysElapsed >= rules.maximumCalendarDays ||
      snapshot.tradingDays >= rules.maximumTradingDays) {
    return { status: "EXPIRED", reasons: ["CHALLENGE_TIME_LIMIT_REACHED"], profitPct, ruleVersion: rules.ruleVersion };
  }
  return { status: "ACTIVE", reasons: [], profitPct, ruleVersion: rules.ruleVersion };
}
