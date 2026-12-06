import { analyseScalping } from "./scalping-engine.js";
import { evaluateMt5DemoAccountGuards } from "./mt5-demo-account-guards.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const finite = value => typeof value === "number" && Number.isFinite(value);
const positive = value => finite(value) && value > 0;
const MAX_BOT_EXPOSURES = 15;

/**
 * Run one read-only decision cycle against the paired MT5 DEMO account.
 *
 * Account protection is evaluated from the fresh broker portfolio before
 * signal analysis, entry settings or market-feed availability. This ensures
 * a daily-loss / protected-profit HALT is not skipped merely because the
 * strategy has no entry signal, the user has not entered a lot size, the
 * terminal is STOPPED, or the symbol quote feed is unavailable.
 *
 * This is not an order executor: all returned entry/close intents are
 * explicitly non-executable. It never submits, queues or closes orders.
 */
export async function evaluateMt5DemoScalpingCycle({
  adapter,
  scope,
  symbol,
  config = {},
  accountGuardState,
  lotSize,
  now = () => Date.now(),
  analyse = analyseScalping
} = {}) {
  if (scope?.accountMode !== "DEMO" || scope?.broker !== "MT5" ||
      !UUID_RE.test(String(scope?.accountRef || "")) ||
      typeof scope?.userId !== "string" || !scope.userId.trim()) {
    throw new Error("Scalping decision cycles require the exact paired MT5 DEMO account.");
  }
  if (typeof adapter?.loadScalpingMarketData !== "function" ||
      typeof adapter?.loadSnapshot !== "function" ||
      typeof adapter?.prepareScalpingMarketOrder !== "function" ||
      typeof analyse !== "function" || typeof now !== "function") {
    throw new TypeError("A market-data adapter, portfolio reader and strategy analyser are required.");
  }
  if (typeof symbol !== "string" || !symbol.trim() || symbol.length > 64) {
    throw new TypeError("An exact broker symbol is required.");
  }

  const observedNow = now();
  if (!finite(observedNow)) throw new TypeError("A valid decision-cycle clock is required.");

  // Read the fresh broker portfolio first. Guard state is attached by the
  // authenticated bridge to this exact snapshot and is never caller supplied.
  const portfolio = await adapter.loadSnapshot(scope);
  if (!portfolio || portfolio.userId !== scope.userId ||
      portfolio.accountMode !== "DEMO" ||
      portfolio.accountRef !== scope.accountRef || !Array.isArray(portfolio.positions) ||
      !Array.isArray(portfolio.pendingOrders) ||
      portfolio.accountCurrency !== "USD" || !finite(portfolio.balance) || portfolio.balance < 0 ||
      !finite(portfolio.equity) || portfolio.equity < 0 ||
      !finite(portfolio.freeMargin) || portfolio.freeMargin < 0) {
    throw new Error("A fresh, owner-matched MT5 DEMO portfolio is required before a decision can advance.");
  }

  const emergency = portfolio.emergency;
  if (!emergency || typeof emergency.marketDataConnected !== "boolean" ||
      typeof emergency.brokerConnected !== "boolean" ||
      typeof emergency.botEnabled !== "boolean" ||
      typeof emergency.killSwitchActive !== "boolean") {
    return Object.freeze({
      status: "WAIT",
      reason: "BROKER_EMERGENCY_STATE_UNAVAILABLE",
      broker: "MT5", accountMode: "DEMO",
      accountRef: scope.accountRef, symbol,
      executionAuthorized: false
    });
  }

  const botPositions = portfolio.positions.filter(position =>
    position?.source === "BOT" && position.status === "OPEN" &&
    position.accountMode === "DEMO" && position.accountRef === scope.accountRef
  );
  const botPendingOrders = portfolio.pendingOrders.filter(order =>
    order?.source === "BOT" && order.status === "PENDING" &&
    order.accountMode === "DEMO" && order.accountRef === scope.accountRef
  );
  const botExposureCount = botPositions.length + botPendingOrders.length;
  const botRiskItems = [...botPositions, ...botPendingOrders];
  const unverifiedStopRiskCount = botRiskItems.filter(item =>
    item?.stopRiskStatus !== "VERIFIED" || !finite(item.stopRiskUsd) || item.stopRiskUsd < 0
  ).length;
  if (unverifiedStopRiskCount > 0) {
    return Object.freeze({
      status: "WAIT", reason: "BOT_OPEN_STOP_RISK_UNVERIFIED",
      unverifiedStopRiskCount, broker: "MT5", accountMode: "DEMO",
      accountRef: scope.accountRef, symbol, executionAuthorized: false
    });
  }
  const botOpenStopRiskUsd = botRiskItems.reduce((total, item) => total + item.stopRiskUsd, 0);
  const maxTotalOpenRiskUsd = portfolio.balance * 2.0 / 100;
  if (!finite(botOpenStopRiskUsd) || !finite(maxTotalOpenRiskUsd) || maxTotalOpenRiskUsd <= 0) {
    return Object.freeze({ status: "WAIT", reason: "BOT_OPEN_STOP_RISK_INVALID",
      broker: "MT5", accountMode: "DEMO", accountRef: scope.accountRef, symbol, executionAuthorized: false });
  }

  // Account-wide loss/profit guards run independently of entry readiness.
  // The persisted baseline and peak must accompany this exact broker snapshot.
  const trustedAccountGuardState = portfolio.accountGuardState;
  if (!trustedAccountGuardState || typeof trustedAccountGuardState !== "object") {
    return Object.freeze({
      status: "WAIT",
      reason: "ACCOUNT_GUARD_STATE_UNAVAILABLE",
      broker: "MT5",
      accountMode: "DEMO",
      accountRef: scope.accountRef,
      symbol,
      executionAuthorized: false
    });
  }
  const botFloatingProfitUsd = botPositions.reduce((total, position) => {
    const profit = position.profitUsd;
    return total + (finite(profit) ? profit : NaN);
  }, 0);
  const guards = evaluateMt5DemoAccountGuards({
    accountMode: "DEMO",
    accountRef: scope.accountRef,
    expectedAccountRef: trustedAccountGuardState.accountRef,
    accountCurrency: portfolio.accountCurrency,
    dayKey: trustedAccountGuardState.dayKey,
    expectedDayKey: trustedAccountGuardState.expectedDayKey,
    dayStartBalance: trustedAccountGuardState.dayStartBalance,
    currentEquity: portfolio.equity,
    botFloatingProfitUsd,
    peakBotFloatingProfitUsd: trustedAccountGuardState.peakBotFloatingProfitUsd,
    dailyLossLimitPct: 20,
    portfolioActivationUsd: 20,
    portfolioGivebackPct: 20
  });
  if (!guards.valid) {
    return Object.freeze({
      status: "WAIT",
      reason: "ACCOUNT_GUARD_STATE_INVALID",
      guardReasons: guards.reasons,
      broker: "MT5", accountMode: "DEMO",
      accountRef: scope.accountRef, symbol,
      executionAuthorized: false
    });
  }
  if (guards.haltBot) {
    // These exact owner/account-bound close intents are planning evidence only.
    // The later executor must independently reconcile each ticket before close.
    // A database row ID is not a broker ticket. If the terminal snapshot
    // omitted the broker order identity, do not manufacture a cancellation
    // target or proceed to close positions while that pending order may fill.
    const unresolvedPendingOrderIdentityCount = botPendingOrders.filter(order =>
      !/^[1-9][0-9]{0,19}$/.test(String(order?.brokerOrderId || ""))
    ).length;
    const cancelPendingOrderIntents = botPendingOrders
      .filter(order => /^[1-9][0-9]{0,19}$/.test(String(order?.brokerOrderId || "")))
      .map(order => Object.freeze({
        broker: "MT5",
        accountMode: "DEMO",
        accountRef: scope.accountRef,
        orderTicket: String(order.brokerOrderId),
        symbol: order.symbol,
        reason: "ACCOUNT_PROTECTION_TRIGGERED",
        executionAuthorized: false
      }));
    // A database row ID is never a broker position ticket. Only the
    // numeric ticket captured from the authenticated MT5 snapshot is eligible
    // for a close intent; if any bot position lacks it, block the whole close
    // batch rather than risk targeting an unrelated broker position.
    const unresolvedBotPositionIdentityCount = botPositions.filter(position =>
      !/^[1-9][0-9]{0,19}$/.test(String(position?.brokerPositionId || ""))
    ).length;
    const closePositionIntents = botPositions
      .filter(position => /^[1-9][0-9]{0,19}$/.test(String(position?.brokerPositionId || "")))
      .map(position => Object.freeze({
        broker: "MT5",
        accountMode: "DEMO",
        accountRef: scope.accountRef,
        positionTicket: String(position.brokerPositionId),
        symbol: position.symbol,
        side: position.direction,
        volume: position.volume,
        reason: "ACCOUNT_PROTECTION_TRIGGERED",
        executionAuthorized: false
      }));
    return Object.freeze({
      status: "HALT_REQUIRED",
      reason: "ACCOUNT_PROTECTION_TRIGGERED",
      guardReasons: guards.reasons,
      cancelBotPendingOrdersRequired: botPendingOrders.length > 0,
      pendingOrderCancellationBlocked: unresolvedPendingOrderIdentityCount > 0,
      unresolvedPendingOrderIdentityCount,
      cancelPendingOrderIntents: Object.freeze(cancelPendingOrderIntents),
      unresolvedBotPositionIdentityCount,
      positionClosureBlocked: unresolvedBotPositionIdentityCount > 0,
      closeBotPositionsRequired: closePositionIntents.length > 0,
      closePositionIntents: Object.freeze(closePositionIntents),
      guards,
      broker: "MT5", accountMode: "DEMO",
      accountRef: scope.accountRef, symbol,
      executionAuthorized: false
    });
  }

  // Protection above remains active when the bot is stopped or the symbol
  // feed is disconnected. These states only prevent admission of new entries.
  if (!emergency.marketDataConnected || !emergency.brokerConnected ||
      !emergency.botEnabled || emergency.killSwitchActive) {
    return Object.freeze({
      status: "WAIT",
      reason: emergency.killSwitchActive ? "BROKER_KILL_SWITCH_ACTIVE" :
        !emergency.botEnabled ? "BOT_NOT_STARTED" :
        !emergency.brokerConnected ? "BROKER_CONNECTION_UNAVAILABLE" :
          "MARKET_DATA_CONNECTION_UNAVAILABLE",
      broker: "MT5", accountMode: "DEMO",
      accountRef: scope.accountRef, symbol,
      executionAuthorized: false
    });
  }

  if (botExposureCount >= MAX_BOT_EXPOSURES) {
    return Object.freeze({
      status: "WAIT",
      reason: "BOT_POSITION_LIMIT_REACHED",
      broker: "MT5",
      accountMode: "DEMO",
      accountRef: scope.accountRef,
      symbol,
      botOpenPositions: botPositions.length,
      botPendingOrders: botPendingOrders.length,
      botExposureCount,
      maxBotOpenPositions: MAX_BOT_EXPOSURES,
      executionAuthorized: false
    });
  }

  // Enforce the same 2% portfolio-wide stop-risk ceiling as Tiger Scheme.
  // Broker-side OrderCalcProfit evidence is required for every bot position and
  // pending order; absent/invalid stop risk blocks new entries, never guesses.
  const allBotRiskItems = [...botPositions, ...botPendingOrders];
  const botRiskEvidenceValid = allBotRiskItems.every(item =>
    item?.stopRiskStatus === "VERIFIED" && finite(item.stopRiskUsd) && item.stopRiskUsd >= 0
  );
  if (!botRiskEvidenceValid) {
    return Object.freeze({
      status: "WAIT",
      reason: "BOT_OPEN_STOP_RISK_UNVERIFIED",
      broker: "MT5", accountMode: "DEMO",
      accountRef: scope.accountRef, symbol,
      executionAuthorized: false
    });
  }
  const botOpenStopRiskUsd = allBotRiskItems.reduce((total, item) => total + item.stopRiskUsd, 0);
  const maxTotalOpenRiskUsd = portfolio.equity * 0.02;
  if (!finite(botOpenStopRiskUsd) || !finite(maxTotalOpenRiskUsd) ||
      maxTotalOpenRiskUsd <= 0 || botOpenStopRiskUsd > maxTotalOpenRiskUsd + 1e-8) {
    return Object.freeze({
      status: "WAIT",
      reason: "MAX_TOTAL_OPEN_RISK_REACHED",
      botOpenStopRiskUsd,
      maxTotalOpenRiskUsd,
      broker: "MT5", accountMode: "DEMO",
      accountRef: scope.accountRef, symbol,
      executionAuthorized: false
    });
  }

  const market = await adapter.loadScalpingMarketData(scope, symbol);
  if (!market || market.broker !== "MT5" || market.accountMode !== "DEMO" ||
      market.accountRef !== scope.accountRef || market.instrument !== symbol ||
      market.tick?.source !== "MT5" || market.tick?.accountRef !== scope.accountRef ||
      market.tick?.instrument !== symbol) {
    throw new Error("Scalping market feed does not match the paired MT5 DEMO account and symbol.");
  }

  const analysis = analyse({
    instrument: symbol,
    candles: market.candles,
    tick: market.tick,
    trendCandles: market.trendCandles,
    contextCandles: market.contextCandles,
    now: observedNow,
    config: { ...config, requireLiquiditySweepContinuation: true }
  });
  if (!analysis || !["BUY", "SELL", "WAIT"].includes(analysis.direction)) {
    throw new Error("Scalping analyser returned an invalid decision.");
  }
  if (analysis.direction === "WAIT") {
    return Object.freeze({
      status: "WAIT",
      reason: analysis.reason || "NO_QUALIFIED_SETUP",
      broker: "MT5",
      accountMode: "DEMO",
      accountRef: scope.accountRef,
      symbol,
      executionAuthorized: false
    });
  }

  if (analysis.brokerAccountRef !== scope.accountRef ||
      analysis.marketDataSource !== "MT5" ||
      analysis.instrument !== symbol ||
      !["BUY", "SELL"].includes(analysis.direction) ||
      ![analysis.entry, analysis.stopLoss, analysis.takeProfit].every(positive) ||
      !finite(analysis.riskReward) || analysis.riskReward < 1.5 || analysis.riskReward > 3) {
    throw new Error("Strategy candidate is missing verified MT5 identity or valid protective levels.");
  }

  // Apply the same independent market-risk veto used by the standalone MT5 EA.
  // A missing adapter, UNKNOWN source, stale timestamp or expired approval is WAIT.
  if (typeof adapter.loadMarketRiskGate !== "function") {
    return Object.freeze({
      status: "WAIT",
      reason: "MARKET_INTELLIGENCE_GATE_UNAVAILABLE",
      broker: "MT5", accountMode: "DEMO",
      accountRef: scope.accountRef, symbol,
      executionAuthorized: false
    });
  }
  const marketRiskGate = await adapter.loadMarketRiskGate(scope, symbol, {
    tick: market.tick,
    analysis,
    now: observedNow
  });
  const gateCheckedAt = Date.parse(marketRiskGate?.checkedAt || "");
  const newsStamp = Date.parse(marketRiskGate?.sources?.news?.checkedAt || "");
  const calendarStamp = Date.parse(marketRiskGate?.sources?.calendar?.checkedAt || "");
  const gateSourcesFresh =
    finite(newsStamp) && newsStamp <= observedNow && observedNow - newsStamp <= 15 * 60_000 &&
    finite(calendarStamp) && calendarStamp <= observedNow && observedNow - calendarStamp <= 60_000;
  const gateFresh = Number.isSafeInteger(marketRiskGate?.expiresAtUnix) &&
    marketRiskGate.expiresAtUnix >= Math.floor(observedNow / 1000) &&
    marketRiskGate.expiresAtUnix <= Math.floor(observedNow / 1000) + 60 &&
    finite(gateCheckedAt) && gateCheckedAt <= observedNow && observedNow - gateCheckedAt <= 60_000;
  const goldRequired = /^XAUUSD(?:[._-].*)?$/i.test(symbol);
  const goldPass = !goldRequired || marketRiskGate?.sources?.independentGold?.status === "PASS";
  const marketRiskApproved = marketRiskGate?.decision === "ALLOW" &&
    marketRiskGate?.allowEntries === true &&
    marketRiskGate?.executionAuthorized === false &&
    marketRiskGate?.accountMode === "DEMO" &&
    marketRiskGate?.accountRef === scope.accountRef &&
    marketRiskGate?.instrument === symbol &&
    marketRiskGate?.marketIntelligence?.direction === analysis.direction &&
    marketRiskGate?.sources?.news?.status === "CLEAR" &&
    marketRiskGate?.sources?.calendar?.status === "CLEAR" &&
    gateSourcesFresh && gateFresh && goldPass;
  if (!marketRiskApproved) {
    return Object.freeze({
      status: "WAIT",
      reason: !gateFresh || !gateSourcesFresh ? "MARKET_INTELLIGENCE_GATE_STALE" :
        !goldPass ? "INDEPENDENT_GOLD_REFERENCE_UNVERIFIED" :
          (Array.isArray(marketRiskGate?.reasons) && marketRiskGate.reasons[0]) ||
          "MARKET_INTELLIGENCE_CLEARANCE_UNVERIFIED",
      marketRiskGate,
      broker: "MT5", accountMode: "DEMO",
      accountRef: scope.accountRef, symbol,
      executionAuthorized: false
    });
  }

  const riskBudgetAccountCurrency = portfolio.equity * 0.25 / 100;
  const intent = await adapter.prepareScalpingMarketOrder(scope, {
    symbol,
    side: analysis.direction,
    stopLoss: analysis.stopLoss,
    takeProfit: analysis.takeProfit,
    riskBudgetAccountCurrency,
    // The broker adapter sizes volume automatically from the 0.25% USD risk budget.
    // The user interface does not expose manual lot sizing for this automated bot.
    accountCurrency: portfolio.accountCurrency
  });
  if (!intent || intent.broker !== "MT5" || intent.accountMode !== "DEMO" ||
      intent.accountRef !== scope.accountRef || intent.symbol !== symbol ||
      intent.side !== analysis.direction || intent.executionAuthorized !== false ||
      !positive(intent.volume) ||
      !positive(intent.stopLoss) || !positive(intent.takeProfit) ||
      !positive(intent.bufferedLossAccountCurrency) ||
      intent.bufferedLossAccountCurrency > riskBudgetAccountCurrency + 1e-8) {
    throw new Error("Broker-prepared scalping intent failed identity, volume or 0.25% risk-budget verification.");
  }

  if (botOpenStopRiskUsd + intent.bufferedLossAccountCurrency > maxTotalOpenRiskUsd + 1e-8) {
    return Object.freeze({
      status: "WAIT",
      reason: "MAX_TOTAL_OPEN_RISK_REACHED",
      botOpenStopRiskUsd,
      plannedEntryRiskUsd: intent.bufferedLossAccountCurrency,
      maxTotalOpenRiskUsd,
      broker: "MT5", accountMode: "DEMO",
      accountRef: scope.accountRef, symbol,
      executionAuthorized: false
    });
  }

  if (botOpenStopRiskUsd + intent.bufferedLossAccountCurrency > maxTotalOpenRiskUsd + 1e-8) {
    return Object.freeze({
      status: "WAIT", reason: "MAX_TOTAL_OPEN_RISK_REACHED",
      botOpenStopRiskUsd, maxTotalOpenRiskUsd,
      proposedRiskAccountCurrency: intent.bufferedLossAccountCurrency,
      broker: "MT5", accountMode: "DEMO", accountRef: scope.accountRef, symbol,
      executionAuthorized: false
    });
  }
  return Object.freeze({
    status: "ORDER_INTENT_READY_FOR_EXECUTOR",
    broker: "MT5",
    accountMode: "DEMO",
    accountRef: scope.accountRef,
    symbol,
    botOpenPositions: botPositions.length,
    botPendingOrders: botPendingOrders.length,
    botExposureCount,
    maxBotOpenPositions: MAX_BOT_EXPOSURES,
    signal: Object.freeze({
      direction: analysis.direction,
      entry: intent.requestedPrice,
      stopLoss: intent.stopLoss,
      takeProfit: intent.takeProfit,
      riskReward: intent.rewardRisk,
      confidence: analysis.confidence,
      signalAsOf: analysis.signalAsOf,
      reason: analysis.reason,
      indicators: analysis.indicators
    }),
    intent,
    marketRiskGate,
    botOpenStopRiskUsd,
    maxTotalOpenRiskUsd,
    riskBudgetAccountCurrency,
    botOpenStopRiskUsd,
    maxTotalOpenRiskUsd,
    executionAuthorized: false
  });
}
