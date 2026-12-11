import test from "node:test";
import assert from "node:assert/strict";
import { evaluateMt5DemoScalpingCycle } from "../lib/mt5-demo-scalping-strategy.js";

const scope = {
  userId: "owner-1",
  broker: "MT5",
  accountMode: "DEMO",
  accountRef: "550e8400-e29b-41d4-a716-446655440000"
};
const market = {
  broker: "MT5", accountMode: "DEMO", accountRef: scope.accountRef,
  instrument: "XAUUSD.a",
  tick: { source: "MT5", accountRef: scope.accountRef, instrument: "XAUUSD.a" },
  candles: [], trendCandles: [], contextCandles: {}
};
const guardState = { accountRef: scope.accountRef, dayKey: "2026-12-03", expectedDayKey: "2026-12-03", dayStartBalance: 10000, peakBotFloatingProfitUsd: 0 };
const signal = {
  direction: "BUY", instrument: "XAUUSD.a", brokerAccountRef: scope.accountRef,
  marketDataSource: "MT5", entry: 2300, stopLoss: 2298, takeProfit: 2304,
  riskReward: 2, confidence: 80, signalAsOf: "2026-12-03T10:00:00.000Z",
  reason: "TEST_CONFIRMED_SETUP", indicators: {}
};

function makeAdapter({ positions = [], pendingOrders = [], includePendingOrders = true, feed = market, storedGuardState = guardState, gateResult = null } = {}) {
  const calls = [];
  return {
    calls,
    async loadScalpingMarketData(receivedScope, symbol) {
      calls.push("market");
      assert.equal(receivedScope.accountRef, scope.accountRef);
      assert.equal(symbol, "XAUUSD.a");
      return feed;
    },
    async loadSnapshot(receivedScope) {
      calls.push("portfolio");
      assert.equal(receivedScope.accountRef, scope.accountRef);
      return { userId: scope.userId, accountMode: "DEMO", accountRef: scope.accountRef, positions: positions.map(position => ({
        ...position,
        stopRiskUsd: position.stopRiskUsd ?? 0,
        stopRiskStatus: position.stopRiskStatus ?? "VERIFIED"
      })),
        ...(includePendingOrders ? { pendingOrders: pendingOrders.map(order => ({
          ...order,
          stopRiskUsd: order.stopRiskUsd ?? 0,
          stopRiskStatus: order.stopRiskStatus ?? "VERIFIED"
        })) } : {}),
        accountCurrency: "USD", balance: 10000, equity: 10000, freeMargin: 9000,
        emergency: { marketDataConnected: true, brokerConnected: true, botEnabled: true, killSwitchActive: false },
        accountGuardState: storedGuardState };
    },
    async loadMarketRiskGate(receivedScope, symbol, context) {
      calls.push("gate");
      assert.equal(receivedScope.accountRef, scope.accountRef);
      assert.equal(symbol, "XAUUSD.a");
      const checkedAt = new Date(context.now).toISOString();
      return gateResult || {
        decision: "ALLOW", allowEntries: true, executionAuthorized: false,
        accountMode: "DEMO", accountRef: scope.accountRef, instrument: symbol,
        marketIntelligence: { decision: "SIGNAL_READY_FOR_RISK_GATE", direction: "BUY" },
        checkedAt, expiresAtUnix: Math.floor(context.now / 1000) + 30,
        sources: {
          news: { status: "CLEAR", checkedAt },
          calendar: { status: "CLEAR", checkedAt },
          independentGold: { status: "PASS" }
        },
        reasons: []
      };
    },
    async prepareScalpingMarketOrder(receivedScope, order) {
      calls.push("prepare");
      assert.equal(receivedScope.accountRef, scope.accountRef);
      assert.equal(order.riskBudgetAccountCurrency, 50);
      assert.equal(order.requestedVolume, undefined, "automated scalping must use broker-derived risk sizing, not a manual lot input");
      return { broker: "MT5", accountMode: "DEMO", accountRef: scope.accountRef,
        symbol: order.symbol, side: order.side, volume: 0.01, requestedPrice: 2300,
        stopLoss: 2298, takeProfit: 2304, rewardRisk: 2,
        bufferedLossAccountCurrency: 20, executionAuthorized: false };
    }
  };
}

test("MT5 DEMO strategy cycle requires exact paired DEMO identity", async () => {
  const adapter = makeAdapter();
  await assert.rejects(() => evaluateMt5DemoScalpingCycle({
    adapter, scope: { broker: "MT5", accountMode: "DEMO", accountRef: scope.accountRef }, symbol: "XAUUSD.a"
  }), /exact paired MT5 DEMO account/);
  await assert.rejects(() => evaluateMt5DemoScalpingCycle({
    adapter, scope: { ...scope, accountMode: "REAL" }, symbol: "XAUUSD.a"
  }), /paired MT5 DEMO/);
  assert.deepEqual(adapter.calls, []);
});

test("WAIT decisions do not request portfolio or prepare any order", async () => {
  const adapter = makeAdapter();
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a", accountGuardState: guardState, now: () => 1_800_000_000_000,
    lotSize: 0.01,
    analyse: input => {
      assert.equal(input.config.requireLiquiditySweepContinuation, true);
      return { direction: "WAIT", reason: "NO_QUALIFIED_SETUP" };
    }
  });
  assert.equal(result.status, "WAIT");
  assert.equal(result.executionAuthorized, false);
  assert.deepEqual(adapter.calls, ["portfolio", "market"]);
});

test("qualified signal is tied to MT5 DEMO portfolio and remains non-executable", async () => {
  const adapter = makeAdapter({
    positions: [{ source: "BOT", status: "OPEN", accountMode: "DEMO", accountRef: scope.accountRef, profitUsd: 0, stopRiskUsd: 0, stopRiskStatus: "VERIFIED" }]
  });
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a", accountGuardState: guardState, now: () => 1_800_000_000_000,
    lotSize: 0.01,
    analyse: input => {
      assert.equal(input.config.requireLiquiditySweepContinuation, true);
      return signal;
    }
  });
  assert.equal(result.status, "ORDER_INTENT_READY_FOR_EXECUTOR");
  assert.equal(result.signal.direction, "BUY");
  assert.equal(result.botOpenPositions, 1);
  assert.equal(result.executionAuthorized, false);
  assert.equal(result.intent.executionAuthorized, false);
  assert.equal(result.riskBudgetAccountCurrency, 50);
  assert.deepEqual(adapter.calls, ["portfolio", "market", "gate", "prepare"]);
});


test("qualified signal is automatically risk-sized without a user-entered lot size", async () => {
  const adapter = makeAdapter();
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a", accountGuardState: guardState,
    now: () => 1_800_000_000_000, analyse: () => signal
  });
  assert.equal(result.status, "ORDER_INTENT_READY_FOR_EXECUTOR");
  assert.equal(result.intent.volume, 0.01);
  assert.equal(result.executionAuthorized, false);
  assert.deepEqual(adapter.calls, ["portfolio", "market", "gate", "prepare"]);
});

test("14 open bot positions plus one pending bot order block another signal", async () => {
  const positions = Array.from({ length: 14 }, () => ({
    source: "BOT", status: "OPEN", accountMode: "DEMO",
    accountRef: scope.accountRef, profitUsd: 0
  }));
  const pendingOrders = [{
    source: "BOT", status: "PENDING", accountMode: "DEMO",
    accountRef: scope.accountRef, volume: 0.01
  }];
  const adapter = makeAdapter({ positions, pendingOrders });
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a", lotSize: 0.01,
    now: () => 1_800_000_000_000, analyse: () => signal
  });
  assert.equal(result.status, "WAIT");
  assert.equal(result.reason, "BOT_POSITION_LIMIT_REACHED");
  assert.equal(result.botOpenPositions, 14);
  assert.equal(result.botPendingOrders, 1);
  assert.equal(result.botExposureCount, 15);
  assert.deepEqual(adapter.calls, ["portfolio"]);
});

test("missing pending-order inventory blocks scalping admission", async () => {
  const adapter = makeAdapter({ includePendingOrders: false });
  await assert.rejects(() => evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a", lotSize: 0.01,
    now: () => 1_800_000_000_000, analyse: () => signal
  }), /fresh, owner-matched MT5 DEMO portfolio/);
  assert.deepEqual(adapter.calls, ["portfolio"]);
});

test("15 existing bot positions block another signal", async () => {
  const positions = Array.from({ length: 15 }, () => ({
    source: "BOT", status: "OPEN", accountMode: "DEMO", accountRef: scope.accountRef, profitUsd: 0
  }));
  const adapter = makeAdapter({ positions });
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a", accountGuardState: guardState, now: () => 1_800_000_000_000,
    lotSize: 0.01,
    analyse: () => signal
  });
  assert.equal(result.status, "WAIT");
  assert.equal(result.reason, "BOT_POSITION_LIMIT_REACHED");
  assert.equal(result.executionAuthorized, false);
  assert.deepEqual(adapter.calls, ["portfolio"]);
});

test("cross-owner portfolio snapshots fail closed before market analysis", async () => {
  const adapter = makeAdapter();
  const original = adapter.loadSnapshot;
  adapter.loadSnapshot = async receivedScope => ({
    ...(await original(receivedScope)), userId: "another-owner"
  });
  await assert.rejects(() => evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a", lotSize: 0.01,
    now: () => 1_800_000_000_000, analyse: () => signal
  }), /owner-matched MT5 DEMO portfolio/);
  assert.deepEqual(adapter.calls, ["portfolio"]);
});

test("feed and strategy identity mismatches fail closed", async () => {
  const adapter = makeAdapter({
    feed: { ...market, accountRef: "other-account" }
  });
  await assert.rejects(() => evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a"
  }), /feed does not match/);
  const mismatchedPortfolio = makeAdapter({
    positions: []
  });
  mismatchedPortfolio.loadSnapshot = async () => ({
    accountMode: "REAL", accountRef: scope.accountRef, positions: []
  });
  await assert.rejects(() => evaluateMt5DemoScalpingCycle({
    adapter: mismatchedPortfolio, scope, symbol: "XAUUSD.a", accountGuardState: guardState,
    lotSize: 0.01,
    analyse: () => signal
  }), /owner-matched/);
});


test("broker kill switch blocks new scalping intents before broker preparation", async () => {
  const adapter = makeAdapter();
  const original = adapter.loadSnapshot;
  adapter.loadSnapshot = async receivedScope => ({
    ...(await original(receivedScope)),
    emergency: { marketDataConnected: true, brokerConnected: true, botEnabled: true, killSwitchActive: true }
  });
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a", lotSize: 0.01,
    now: () => 1_800_000_000_000, analyse: () => signal
  });
  assert.equal(result.status, "WAIT");
  assert.equal(result.reason, "BROKER_KILL_SWITCH_ACTIVE");
  assert.deepEqual(adapter.calls, ["portfolio"]);
});

test("broker or market-data disconnect blocks new scalping intents", async () => {
  for (const emergency of [
    { marketDataConnected: true, brokerConnected: false, botEnabled: true, killSwitchActive: false },
    { marketDataConnected: false, brokerConnected: true, botEnabled: true, killSwitchActive: false },
    { marketDataConnected: true, brokerConnected: true, botEnabled: false, killSwitchActive: false }
  ]) {
    const adapter = makeAdapter();
    const original = adapter.loadSnapshot;
    adapter.loadSnapshot = async receivedScope => ({
      ...(await original(receivedScope)), emergency
    });
    const result = await evaluateMt5DemoScalpingCycle({
      adapter, scope, symbol: "XAUUSD.a", lotSize: 0.01,
      now: () => 1_800_000_000_000, analyse: () => signal
    });
    assert.equal(result.status, "WAIT");
    assert.ok([
      "BROKER_CONNECTION_UNAVAILABLE",
      "MARKET_DATA_CONNECTION_UNAVAILABLE",
      "BOT_NOT_STARTED"
    ].includes(result.reason));
    assert.deepEqual(adapter.calls, ["portfolio"]);
  }
});

test("missing emergency state fails closed before any broker intent is prepared", async () => {
  const adapter = makeAdapter();
  const original = adapter.loadSnapshot;
  adapter.loadSnapshot = async receivedScope => {
    const snapshot = await original(receivedScope);
    delete snapshot.emergency;
    return snapshot;
  };
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a", lotSize: 0.01,
    now: () => 1_800_000_000_000, analyse: () => signal
  });
  assert.equal(result.status, "WAIT");
  assert.equal(result.reason, "BROKER_EMERGENCY_STATE_UNAVAILABLE");
  assert.deepEqual(adapter.calls, ["portfolio"]);
});

test("missing durable account guard baseline blocks scalping entries", async () => {
  const adapter = makeAdapter({ storedGuardState: null });
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a", accountGuardState: guardState, now: () => 1_800_000_000_000,
    lotSize: 0.01,
    analyse: () => signal
  });
  assert.equal(result.status, "WAIT");
  assert.equal(result.reason, "ACCOUNT_GUARD_STATE_UNAVAILABLE");
  assert.deepEqual(adapter.calls, ["portfolio"]);
});

test("account guard runs before signal, lot-size and terminal start gates", async () => {
  const adapter = makeAdapter({
    positions: [{
      id: "bot-guard-303", brokerPositionId: "303", source: "BOT", status: "OPEN",
      accountMode: "DEMO", accountRef: scope.accountRef, symbol: "XAUUSD.a",
      direction: "BUY", volume: 0.01, profitUsd: -25
    }],
    storedGuardState: { ...guardState, dayStartBalance: 10000 }
  });
  const original = adapter.loadSnapshot;
  adapter.loadSnapshot = async receivedScope => ({
    ...(await original(receivedScope)),
    equity: 7900,
    emergency: {
      marketDataConnected: false, brokerConnected: true,
      botEnabled: false, killSwitchActive: true
    }
  });
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a",
    // No lot size and no entry analysis are supplied: protection must still run.
    analyse: () => { throw new Error("entry analysis must not run after account guard HALT"); }
  });
  assert.equal(result.status, "HALT_REQUIRED");
  assert.ok(result.guardReasons.includes("DAILY_LOSS_LIMIT_REACHED"));
  assert.equal(result.closePositionIntents[0].positionTicket, "303");
  assert.equal(result.executionAuthorized, false);
  assert.deepEqual(adapter.calls, ["portfolio"]);
});

test("zero broker balance, equity and free margin still reach the daily-loss guard", async () => {
  const adapter = makeAdapter({
    positions: [],
    storedGuardState: { ...guardState, dayStartBalance: 10000 }
  });
  const original = adapter.loadSnapshot;
  adapter.loadSnapshot = async receivedScope => ({
    ...(await original(receivedScope)),
    balance: 0, equity: 0, freeMargin: 0
  });
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a",
    analyse: () => { throw new Error("account guard must halt before signal analysis"); }
  });
  assert.equal(result.status, "HALT_REQUIRED");
  assert.ok(result.guardReasons.includes("DAILY_LOSS_LIMIT_REACHED"));
  assert.deepEqual(adapter.calls, ["portfolio"]);
});

test("zero equity and zero free margin do not bypass account protection", async () => {
  const adapter = makeAdapter({
    positions: [{
      id: "bot-zero-404", brokerPositionId: "404", source: "BOT", status: "OPEN",
      accountMode: "DEMO", accountRef: scope.accountRef, symbol: "XAUUSD.a",
      direction: "SELL", volume: 0.01, profitUsd: -10
    }],
    storedGuardState: { ...guardState, dayStartBalance: 10000 }
  });
  const original = adapter.loadSnapshot;
  adapter.loadSnapshot = async receivedScope => ({
    ...(await original(receivedScope)), equity: 0, freeMargin: 0
  });
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a",
    analyse: () => { throw new Error("account guard must halt before signal analysis"); }
  });
  assert.equal(result.status, "HALT_REQUIRED");
  assert.ok(result.guardReasons.includes("DAILY_LOSS_LIMIT_REACHED"));
  assert.equal(result.closePositionIntents[0].positionTicket, "404");
  assert.deepEqual(adapter.calls, ["portfolio"]);
});

test("account guard emits cancellation intents for bot pending orders before any position closes", async () => {
  const pendingOrders = [{
    id: "pending-501", brokerOrderId: "501", source: "BOT", status: "PENDING",
    accountMode: "DEMO", accountRef: scope.accountRef, symbol: "XAUUSD.a"
  }];
  const adapter = makeAdapter({
    positions: [{
      id: "bot-101", brokerPositionId: "101", source: "BOT", status: "OPEN",
      accountMode: "DEMO", accountRef: scope.accountRef, symbol: "XAUUSD.a",
      direction: "BUY", volume: 0.01, profitUsd: -100
    }],
    pendingOrders,
    storedGuardState: { ...guardState, dayStartBalance: 13000 }
  });
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a", now: () => 1_800_000_000_000,
    analyse: () => { throw new Error("guard must halt before analysis"); }
  });
  assert.equal(result.status, "HALT_REQUIRED");
  assert.equal(result.cancelBotPendingOrdersRequired, true);
  assert.deepEqual(result.cancelPendingOrderIntents, [{
    broker: "MT5", accountMode: "DEMO", accountRef: scope.accountRef,
    orderTicket: "501", symbol: "XAUUSD.a",
    reason: "ACCOUNT_PROTECTION_TRIGGERED", executionAuthorized: false
  }]);
  assert.equal(result.closePositionIntents[0].positionTicket, "101");
  assert.equal(result.executionAuthorized, false);
  assert.deepEqual(adapter.calls, ["portfolio"]);
});

test("daily loss guard halts signal admission and requires protective close workflow", async () => {
  const adapter = makeAdapter({
    positions: [
      { id: "bot-101", brokerPositionId: "101", source: "BOT", status: "OPEN",
        accountMode: "DEMO", accountRef: scope.accountRef, symbol: "XAUUSD.a",
        direction: "BUY", volume: 0.01, profitUsd: -100 },
      { id: "manual-202", brokerPositionId: "202", source: "MANUAL", status: "OPEN",
        accountMode: "DEMO", accountRef: scope.accountRef, symbol: "XAUUSD.a",
        direction: "SELL", volume: 0.02, profitUsd: -50 }
    ],
    storedGuardState: { ...guardState, dayStartBalance: 13000 }
  });
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a",
    now: () => 1_800_000_000_000,
    lotSize: 0.01,
    analyse: () => signal
  });
  assert.equal(result.status, "HALT_REQUIRED");
  assert.equal(result.reason, "ACCOUNT_PROTECTION_TRIGGERED");
  assert.equal(result.closeBotPositionsRequired, true);
  assert.deepEqual(result.closePositionIntents, [{
    broker: "MT5", accountMode: "DEMO", accountRef: scope.accountRef,
    positionTicket: "101", symbol: "XAUUSD.a", side: "BUY", volume: 0.01,
    reason: "ACCOUNT_PROTECTION_TRIGGERED", executionAuthorized: false
  }]);
  assert.equal(result.executionAuthorized, false);
  assert.deepEqual(adapter.calls, ["portfolio"]);
});

test("portfolio profit retention breach halts new scalping entries", async () => {
  const adapter = makeAdapter({
    positions: [{ id: "bot-303", brokerPositionId: "303", source: "BOT", status: "OPEN", accountMode: "DEMO",
      accountRef: scope.accountRef, symbol: "XAUUSD.a", direction: "BUY", volume: 0.01, profitUsd: 19 }],
    storedGuardState: { ...guardState, peakBotFloatingProfitUsd: 25 }
  });
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a",
    now: () => 1_800_000_000_000,
    lotSize: 0.01,
    analyse: () => signal
  });
  assert.equal(result.status, "HALT_REQUIRED");
  assert.ok(result.guardReasons.includes("PORTFOLIO_PROTECTED_PROFIT_BREACHED"));
  assert.equal(result.guards.portfolio.protectedProfitUsd, 20);
  assert.equal(result.closeBotPositionsRequired, true);
  assert.deepEqual(adapter.calls, ["portfolio"]);
});


test("unknown kill-switch runtime state blocks intent preparation", async () => {
  const adapter = makeAdapter();
  const original = adapter.loadSnapshot;
  adapter.loadSnapshot = async receivedScope => ({
    ...(await original(receivedScope)),
    emergency: {
      marketDataConnected: true,
      brokerConnected: true,
      killSwitchSupported: true,
      killSwitchActive: null
    }
  });
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a", lotSize: 0.01,
    now: () => 1_800_000_000_000, analyse: () => signal
  });
  assert.equal(result.status, "WAIT");
  assert.equal(result.reason, "BROKER_EMERGENCY_STATE_UNAVAILABLE");
  assert.deepEqual(adapter.calls, ["portfolio"]);
});


test("account guard blocks all closes when a pending bot order has no broker ticket", async () => {
  const adapter = makeAdapter({
    positions: [{
      id: "bot-102", brokerPositionId: "102", source: "BOT", status: "OPEN",
      accountMode: "DEMO", accountRef: scope.accountRef, symbol: "XAUUSD.a",
      direction: "BUY", volume: 0.01, profitUsd: -100
    }],
    pendingOrders: [{
      id: "database-row-503", source: "BOT", status: "PENDING",
      accountMode: "DEMO", accountRef: scope.accountRef, symbol: "XAUUSD.a"
    }],
    storedGuardState: { ...guardState, dayStartBalance: 13000 }
  });
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a",
    now: () => 1_800_000_000_000,
    analyse: () => { throw new Error("guard must halt before analysis"); }
  });
  assert.equal(result.status, "HALT_REQUIRED");
  assert.equal(result.pendingOrderCancellationBlocked, true);
  assert.equal(result.unresolvedPendingOrderIdentityCount, 1);
  assert.deepEqual(result.cancelPendingOrderIntents, []);
  assert.equal(result.closePositionIntents[0].positionTicket, "102");
  assert.equal(result.executionAuthorized, false);
  assert.deepEqual(adapter.calls, ["portfolio"]);
});


test("account guard never substitutes a database position ID for a missing MT5 broker ticket", async () => {
  const adapter = makeAdapter({
    positions: [{
      id: "123456789", source: "BOT", status: "OPEN",
      accountMode: "DEMO", accountRef: scope.accountRef,
      symbol: "XAUUSD.a", direction: "BUY", volume: 0.01, profitUsd: -25
    }]
  });
  const original = adapter.loadSnapshot;
  adapter.loadSnapshot = async receivedScope => ({
    ...(await original(receivedScope)),
    equity: 7900
  });
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a",
    now: () => 1_800_000_000_000,
    analyse: () => signal
  });
  assert.equal(result.status, "HALT_REQUIRED");
  assert.equal(result.unresolvedBotPositionIdentityCount, 1);
  assert.equal(result.positionClosureBlocked, true);
  assert.deepEqual(result.closePositionIntents, []);
  assert.equal(result.executionAuthorized, false);
  assert.deepEqual(adapter.calls, ["portfolio"]);
});

test("qualified website MT5 scalping signal is blocked when market intelligence is UNKNOWN", async () => {
  const adapter = makeAdapter({
    gateResult: {
      decision: "BLOCK", allowEntries: false, executionAuthorized: false,
      accountMode: "DEMO", accountRef: scope.accountRef, instrument: "XAUUSD.a",
      checkedAt: new Date(1_800_000_000_000).toISOString(),
      expiresAtUnix: Math.floor(1_800_000_000_000 / 1000) + 30,
      sources: {
        news: { status: "UNKNOWN", checkedAt: new Date(1_800_000_000_000).toISOString() },
        calendar: { status: "CLEAR", checkedAt: new Date(1_800_000_000_000).toISOString() },
        independentGold: { status: "PASS" }
      },
      reasons: ["NEWS_CLEARANCE_UNVERIFIED"]
    }
  });
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a", now: () => 1_800_000_000_000,
    analyse: () => signal
  });
  assert.equal(result.status, "WAIT");
  assert.equal(result.reason, "NEWS_CLEARANCE_UNVERIFIED");
  assert.equal(result.executionAuthorized, false);
  assert.deepEqual(adapter.calls, ["portfolio", "market", "gate"]);
});

test("website MT5 scalper fails closed if the market-risk gate adapter is missing", async () => {
  const adapter = makeAdapter();
  delete adapter.loadMarketRiskGate;
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a", now: () => 1_800_000_000_000,
    analyse: () => signal
  });
  assert.equal(result.status, "WAIT");
  assert.equal(result.reason, "MARKET_INTELLIGENCE_GATE_UNAVAILABLE");
  assert.equal(result.executionAuthorized, false);
  assert.deepEqual(adapter.calls, ["portfolio", "market"]);
});

test("website MT5 scalper enforces the 2 percent total open-risk cap across positions and pending orders", async () => {
  const adapter = makeAdapter({
    positions: [{
      source: "BOT", status: "OPEN", accountMode: "DEMO",
      accountRef: scope.accountRef, profitUsd: 0, stopRiskUsd: 150, stopRiskStatus: "VERIFIED"
    }],
    pendingOrders: [{
      source: "BOT", status: "PENDING", accountMode: "DEMO",
      accountRef: scope.accountRef, stopRiskUsd: 40, stopRiskStatus: "VERIFIED"
    }]
  });
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a", now: () => 1_800_000_000_000,
    analyse: () => signal
  });
  assert.equal(result.status, "WAIT");
  assert.equal(result.reason, "MAX_TOTAL_OPEN_RISK_REACHED");
  assert.equal(result.botOpenStopRiskUsd, 190);
  assert.equal(result.maxTotalOpenRiskUsd, 200);
  assert.deepEqual(adapter.calls, ["portfolio", "market", "gate", "prepare"]);
});

test("website MT5 scalper blocks new entries when any bot position lacks broker-verified stop risk", async () => {
  const adapter = makeAdapter({
    positions: [{
      source: "BOT", status: "OPEN", accountMode: "DEMO",
      accountRef: scope.accountRef, profitUsd: 0,
      stopRiskUsd: null, stopRiskStatus: "UNAVAILABLE"
    }]
  });
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a", now: () => 1_800_000_000_000,
    analyse: () => signal
  });
  assert.equal(result.status, "WAIT");
  assert.equal(result.reason, "BOT_OPEN_STOP_RISK_UNVERIFIED");
  assert.deepEqual(adapter.calls, ["portfolio"]);
});

test("website MT5 scalper blocks a market gate whose consensus direction differs from its candidate", async () => {
  const adapter = makeAdapter({ gateResult: {
    decision: "ALLOW", allowEntries: true, executionAuthorized: false,
    accountMode: "DEMO", accountRef: scope.accountRef, instrument: "XAUUSD.a",
    marketIntelligence: { decision: "SIGNAL_READY_FOR_RISK_GATE", direction: "SELL" },
    checkedAt: new Date(1_800_000_000_000).toISOString(),
    expiresAtUnix: Math.floor(1_800_000_000_000 / 1000) + 30,
    sources: {
      news: { status: "CLEAR", checkedAt: new Date(1_800_000_000_000).toISOString() },
      calendar: { status: "CLEAR", checkedAt: new Date(1_800_000_000_000).toISOString() },
      independentGold: { status: "PASS" }
    },
    reasons: []
  } });
  const result = await evaluateMt5DemoScalpingCycle({
    adapter, scope, symbol: "XAUUSD.a", now: () => 1_800_000_000_000, analyse: () => signal
  });
  assert.equal(result.status, "WAIT");
  assert.equal(result.executionAuthorized, false);
});