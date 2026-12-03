import { analyseScalping } from "./scalping-engine.js";
import { evaluateMt5DemoAccountGuards } from "./mt5-demo-account-guards.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const finite = value => typeof value === "number" && Number.isFinite(value);
const positive = value => finite(value) && value > 0;
const MAX_BOT_EXPOSURES = 15;

/**
 * Run one read-only scalping decision cycle against the paired MT5 DEMO feed.
 *
 * This is deliberately a signal-stage integration, not an order executor:
 * it returns an explicitly non-executable candidate for the later durable
 * execution ledger/terminal executor. It never submits, queues or closes orders.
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
      !UUID_RE.test(String(scope?.accountRef || ""))) {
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

  const market = await adapter.loadScalpingMarketData(scope, symbol);
  if (!market || market.broker !== "MT5" || market.accountMode !== "DEMO" ||
      market.accountRef !== scope.accountRef || market.instrument !== symbol ||
      market.tick?.source !== "MT5" || market.tick?.accountRef !== scope.accountRef ||
      market.tick?.instrument !== symbol) {
    throw new Error("Scalping market feed does not match the paired MT5 DEMO account and symbol.");
  }

  const observedNow = now();
  if (!finite(observedNow)) throw new TypeError("A valid decision-cycle clock is required.");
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

  if (!positive(lotSize)) {
    return Object.freeze({
      status: "WAIT",
      reason: "MANUAL_LOT_SIZE_REQUIRED",
      broker: "MT5",
      accountMode: "DEMO",
      accountRef: scope.accountRef,
      symbol,
      executionAuthorized: false
    });
  }

  const portfolio = await adapter.loadSnapshot(scope);
  if (!portfolio || portfolio.accountMode !== "DEMO" ||
      portfolio.accountRef !== scope.accountRef || !Array.isArray(portfolio.positions) ||
      !Array.isArray(portfolio.pendingOrders) ||
      portfolio.accountCurrency !== "USD" || !positive(portfolio.balance) ||
      !positive(portfolio.equity) || !positive(portfolio.freeMargin)) {
    throw new Error("A fresh, owner-matched MT5 DEMO portfolio is required before a signal can advance.");
  }
  // The authenticated bridge validates heartbeat age and attaches the
  // emergency state to this exact portfolio snapshot. Never admit a new
  // signal while either connection is down or the broker kill switch is set.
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

  const botPositions = portfolio.positions.filter(position =>
    position?.source === "BOT" && position.status === "OPEN" &&
    position.accountMode === "DEMO" && position.accountRef === scope.accountRef
  );
  const botPendingOrders = portfolio.pendingOrders.filter(order =>
    order?.source === "BOT" && order.status === "PENDING" &&
    order.accountMode === "DEMO" && order.accountRef === scope.accountRef
  );
  const botExposureCount = botPositions.length + botPendingOrders.length;

  // Account-wide loss/profit guards require the persisted state attached by
  // the authenticated bridge to this exact broker portfolio snapshot. Never
  // trust a caller-supplied baseline as a substitute for the server repository.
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
    // Build an exact, owner-scoped close plan for the later broker executor.
    // This is evidence-backed intent only: it never submits a close request.
    const closePositionIntents = botPositions.map(position => Object.freeze({
      broker: "MT5",
      accountMode: "DEMO",
      accountRef: scope.accountRef,
      positionTicket: position.brokerPositionId || position.id,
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
      closeBotPositionsRequired: closePositionIntents.length > 0,
      closePositionIntents: Object.freeze(closePositionIntents),
      guards,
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

  if (analysis.brokerAccountRef !== scope.accountRef ||
      analysis.marketDataSource !== "MT5" ||
      analysis.instrument !== symbol ||
      !["BUY", "SELL"].includes(analysis.direction) ||
      ![analysis.entry, analysis.stopLoss, analysis.takeProfit].every(positive) ||
      !finite(analysis.riskReward) || analysis.riskReward < 1.5 || analysis.riskReward > 3) {
    throw new Error("Strategy candidate is missing verified MT5 identity or valid protective levels.");
  }

  const riskBudgetAccountCurrency = portfolio.balance * 0.25 / 100;
  const intent = await adapter.prepareScalpingMarketOrder(scope, {
    symbol,
    side: analysis.direction,
    stopLoss: analysis.stopLoss,
    takeProfit: analysis.takeProfit,
    riskBudgetAccountCurrency,
    requestedVolume: lotSize,
    accountCurrency: portfolio.accountCurrency
  });
  if (!intent || intent.broker !== "MT5" || intent.accountMode !== "DEMO" ||
      intent.accountRef !== scope.accountRef || intent.symbol !== symbol ||
      intent.side !== analysis.direction || intent.executionAuthorized !== false ||
      !positive(intent.volume) || Math.abs(intent.volume - lotSize) > 1e-8 ||
      !positive(intent.stopLoss) || !positive(intent.takeProfit) ||
      !positive(intent.bufferedLossAccountCurrency) ||
      intent.bufferedLossAccountCurrency > riskBudgetAccountCurrency + 1e-8) {
    throw new Error("Broker-prepared scalping intent failed identity, volume or 0.25% risk-budget verification.");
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
    maxBotOpenPositions: 15,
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
    riskBudgetAccountCurrency,
    executionAuthorized: false
  });
}
