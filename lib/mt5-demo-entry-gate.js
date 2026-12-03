const finite = value => typeof value === "number" && Number.isFinite(value);
const positive = value => finite(value) && value > 0;

/**
 * Final fail-closed admission gate for a future MT5 DEMO entry executor.
 * This gate is deliberately not an order sender and never starts the bot.
 * It keeps entry authorization separate from strategy signal generation.
 */
export function evaluateMt5DemoEntryGate({
  accountRef,
  expectedAccountRef,
  accountMode,
  terminalConnected,
  brokerConnected,
  terminalTradeAllowed,
  mqlTradeAllowed,
  accountTradeAllowed,
  expertTradeAllowed,
  killSwitchActive,
  botRunning,
  strategySignal,
  quote,
  quoteMaxAgeMs = 1500,
  nowMs = Date.now(),
  openBotPositions,
  pendingBotOrders,
  maxOpenPositions = 15,
  proposedRiskUsd,
  remainingDailyRiskUsd,
  portfolioRiskUsd,
  maxPortfolioRiskUsd
} = {}) {
  const reasons = [];
  if (typeof accountRef !== "string" || !accountRef ||
      accountRef !== expectedAccountRef) reasons.push("ACCOUNT_IDENTITY_MISMATCH");
  if (accountMode !== "DEMO") reasons.push("DEMO_ACCOUNT_REQUIRED");
  if (terminalConnected !== true || brokerConnected !== true) reasons.push("BROKER_DISCONNECTED");
  if (terminalTradeAllowed !== true || mqlTradeAllowed !== true ||
      accountTradeAllowed !== true || expertTradeAllowed !== true) reasons.push("TERMINAL_TRADING_NOT_ALLOWED");
  if (killSwitchActive !== false) reasons.push("KILL_SWITCH_ACTIVE");
  if (botRunning !== true) reasons.push("BOT_NOT_RUNNING");
  if (strategySignal !== "BUY" && strategySignal !== "SELL") reasons.push("NO_VALID_STRATEGY_SIGNAL");

  const quoteAge = nowMs - Date.parse(quote?.asOf);
  if (!quote || !positive(quote.bid) || !positive(quote.ask) || quote.ask < quote.bid ||
      !Number.isFinite(quoteAge) || quoteAge < 0 || quoteAge > quoteMaxAgeMs ||
      quote.tradeAllowed !== true) reasons.push("QUOTE_STALE_OR_NOT_TRADEABLE");

  // Pending bot orders consume exposure slots too. Missing inventory is not
  // treated as zero: an executor must prove both inventories before entry.
  const validExposureInventory = Number.isInteger(openBotPositions) && openBotPositions >= 0 &&
    Number.isInteger(pendingBotOrders) && pendingBotOrders >= 0;
  const totalBotExposure = validExposureInventory ? openBotPositions + pendingBotOrders : NaN;
  if (!validExposureInventory || !Number.isInteger(maxOpenPositions) || maxOpenPositions < 1 ||
      totalBotExposure >= Math.min(15, maxOpenPositions)) reasons.push("MAX_CONCURRENT_POSITIONS_REACHED");

  if (!positive(proposedRiskUsd) || !finite(remainingDailyRiskUsd) ||
      remainingDailyRiskUsd < 0 || proposedRiskUsd > remainingDailyRiskUsd + 1e-8) {
    reasons.push("DAILY_RISK_BUDGET_EXCEEDED");
  }
  if (!finite(portfolioRiskUsd) || portfolioRiskUsd < 0 ||
      !positive(maxPortfolioRiskUsd) ||
      portfolioRiskUsd + (positive(proposedRiskUsd) ? proposedRiskUsd : 0) >
        maxPortfolioRiskUsd + 1e-8) {
    reasons.push("PORTFOLIO_RISK_BUDGET_EXCEEDED");
  }

  return Object.freeze({
    authorized: reasons.length === 0,
    accountMode: "DEMO",
    maxOpenPositions: Math.min(15, Number.isInteger(maxOpenPositions) ? maxOpenPositions : 15),\n    totalBotExposure: Number.isInteger(totalBotExposure) ? totalBotExposure : null,
    reasons: Object.freeze(reasons)
  });
}
