const finite = value => typeof value === "number" && Number.isFinite(value);
const positive = value => finite(value) && value > 0;

/**
 * Pure DEMO account-level guard planner.
 * It calculates stop/close decisions but never submits broker orders.
 * The caller must persist day-start balance and peak floating P/L durably.
 */
export function evaluateMt5DemoAccountGuards({
  accountMode, accountRef, expectedAccountRef, accountCurrency,
  dayKey, expectedDayKey, dayStartBalance, currentEquity,
  botFloatingProfitUsd, peakBotFloatingProfitUsd = 0,
  dailyLossLimitPct = 20, portfolioActivationUsd = 20,
  portfolioGivebackPct = 20
} = {}) {
  const reasons = [];
  if (accountMode !== "DEMO") reasons.push("DEMO_ACCOUNT_REQUIRED");
  if (typeof accountRef !== "string" || !accountRef || accountRef !== expectedAccountRef)
    reasons.push("ACCOUNT_IDENTITY_MISMATCH");
  if (accountCurrency !== "USD") reasons.push("USD_ACCOUNT_REQUIRED");
  if (typeof dayKey !== "string" || !/^\\d{4}-\\d{2}-\\d{2}$/.test(dayKey) || dayKey !== expectedDayKey)
    reasons.push("DAY_START_BASELINE_IDENTITY_INVALID");
  if (!positive(dayStartBalance) || !positive(currentEquity) ||
      !finite(botFloatingProfitUsd) || !finite(peakBotFloatingProfitUsd) ||
      peakBotFloatingProfitUsd < 0 || !finite(dailyLossLimitPct) ||
      dailyLossLimitPct <= 0 || dailyLossLimitPct > 100 ||
      !positive(portfolioActivationUsd) || !finite(portfolioGivebackPct) ||
      portfolioGivebackPct < 0 || portfolioGivebackPct >= 100)
    reasons.push("ACCOUNT_GUARD_INPUT_INVALID");

  if (reasons.length) return Object.freeze({
    valid: false, allowNewEntries: false, haltBot: true,
    closeBotPositionsRequired: false, reasons: Object.freeze(reasons)
  });

  const dailyLossLimitUsd = dayStartBalance * dailyLossLimitPct / 100;
  const dailyLossUsd = Math.max(0, dayStartBalance - currentEquity);
  const remainingDailyLossUsd = Math.max(0, dailyLossLimitUsd - dailyLossUsd);
  const dailyLimitReached = dailyLossUsd >= dailyLossLimitUsd;
  const nextPeakFloatingProfitUsd = Math.max(peakBotFloatingProfitUsd, botFloatingProfitUsd);
  const portfolioGuardArmed = nextPeakFloatingProfitUsd >= portfolioActivationUsd;
  const protectedPortfolioProfitUsd = portfolioGuardArmed
    ? nextPeakFloatingProfitUsd * (1 - portfolioGivebackPct / 100) : null;
  const portfolioFloorBreached = portfolioGuardArmed &&
    botFloatingProfitUsd <= protectedPortfolioProfitUsd;
  const haltBot = dailyLimitReached || portfolioFloorBreached;
  const reasonsOut = [];
  if (dailyLimitReached) reasonsOut.push("DAILY_LOSS_LIMIT_REACHED");
  if (portfolioFloorBreached) reasonsOut.push("PORTFOLIO_PROTECTED_PROFIT_BREACHED");

  return Object.freeze({
    valid: true, allowNewEntries: !haltBot, haltBot,
    closeBotPositionsRequired: haltBot, reasons: Object.freeze(reasonsOut),
    daily: Object.freeze({
      dayKey, dayStartBalance, currentEquity, dailyLossLimitPct,
      dailyLossLimitUsd, dailyLossUsd, remainingDailyLossUsd,
      limitReached: dailyLimitReached
    }),
    portfolio: Object.freeze({
      currentFloatingProfitUsd: botFloatingProfitUsd,
      peakFloatingProfitUsd: nextPeakFloatingProfitUsd,
      activationUsd: portfolioActivationUsd,
      givebackPct: portfolioGivebackPct,
      protectedProfitUsd: protectedPortfolioProfitUsd,
      armed: portfolioGuardArmed, floorBreached: portfolioFloorBreached
    })
  });
}
