import test from "node:test";
import assert from "node:assert/strict";
import { admitMt5DemoEntry } from "../lib/mt5-demo-entry-admission.js";

const nowMs = 1_800_000_000_000;
const accountRef = "12345678-1234-4234-8234-123456789012";
const binding = { accountRef, accountMode: "DEMO", userId: "user-1" };
const decision = {
  marketDataSource: "MT5", brokerAccountRef: accountRef, direction: "BUY",
  executionReady: true, executionAuthorized: false, marketGateExpiresAtUnix: Math.floor(nowMs / 1000) + 5,
  instrument: "XAUUSD", entry: 2650.12, stopLoss: 2648.12,
  takeProfit: 2654.12, riskReward: 2,
  signalAsOf: new Date(nowMs).toISOString(), signalCandleEpoch: Math.floor(nowMs / 1000) - 60
};
const snapshot = {
  accountRef, accountMode: "DEMO", accountCurrency: "USD",
  balance: 10000, equity: 10000, freeMargin: 10000, timestamp: new Date(nowMs).toISOString(),
  positions: [], pendingOrders: [], symbols: [{
    symbol: "XAUUSD", bid: 2650.10, ask: 2650.12,
    point: 0.01, quoteTimeMsc: nowMs,
    tradeTickSize: 0.01, tradeTickValueLoss: 1,
    volumeMin: 0.01, volumeMax: 100, volumeStep: 0.01, tradeMode: 4, stopsLevelPoints: 0
  }]
};
const riskState = { verified: true, accountRef, dailyLossPercent: 0, openRiskCurrency: 0 };
const config = {
  approvedSymbols: ["XAUUSD"], magicNumber: 62026001,
  riskPercent: 0.5, maxTotalRiskPercent: 2,
  dailyLossLimitPercent: 2, maxPositions: 15, maxSpreadPoints: 8
};
const run = (overrides = {}) => admitMt5DemoEntry({
  binding, decision, snapshot, riskState, config, nowMs, ...overrides
});

test("admits a fresh, approved, risk-sized BUY only for its paired USD DEMO account", () => {
  const result = run();
  assert.equal(result.admitted, true);
  assert.deepEqual(result.command, {
    symbol: "XAUUSD", side: "BUY", volume: 0.25,
    expectedPrice: 2650.12, stopLoss: 2648.12,
    takeProfit: 2654.12, magicNumber: 62026001
  });
  assert.equal(result.audit.accountMode, "DEMO");
  assert.ok(result.audit.reservedRiskCurrency <= 50);
});

test("fails closed for REAL, wrong-account, non-server or stale strategy decisions", () => {
  for (const [b, d] of [
    [{ ...binding, accountMode: "REAL" }, decision],
    [binding, { ...decision, brokerAccountRef: "87654321-1234-4234-8234-123456789012" }],
    [binding, { ...decision, marketDataSource: "CLIENT" }],
    [binding, { ...decision, signalAsOf: new Date(nowMs - 4000).toISOString() }]
  ]) {
    assert.equal(admitMt5DemoEntry({ binding: b, decision: d, snapshot, riskState, config, nowMs }).admitted, false);
  }
});

test("blocks unapproved instruments, stale quotes, wide spreads and malformed trade geometry", () => {
  assert.equal(run({ decision: { ...decision, instrument: "EURUSD" } }).reason, "INSTRUMENT_NOT_APPROVED");
  assert.equal(run({ snapshot: { ...snapshot, symbols: [{ ...snapshot.symbols[0], quoteTimeMsc: nowMs - 5000 }] } }).reason, "BROKER_QUOTE_STALE");
  assert.equal(run({ snapshot: { ...snapshot, symbols: [{ ...snapshot.symbols[0], ask: 2650.30 }] } }).reason, "SPREAD_LIMIT_EXCEEDED");
  assert.equal(run({ decision: { ...decision, stopLoss: 2651 } }).reason, "STRATEGY_LEVELS_DO_NOT_MATCH_LIVE_QUOTE");
});

test("blocks unverified risk state, daily loss, excessive positions and missing stop-risk valuation", () => {
  assert.equal(run({ riskState: { ...riskState, verified: false } }).reason, "VERIFIED_RISK_STATE_REQUIRED");
  assert.equal(run({ riskState: { ...riskState, dailyLossPercent: 2 } }).reason, "DAILY_LOSS_LIMIT_REACHED");
  const positions = Array.from({ length: 15 }, (_, i) => ({
    ticket: String(i + 1), magic: 62026001,
    stopRiskStatus: "VERIFIED", stopRiskAccountCurrency: 1
  }));
  assert.equal(run({ snapshot: { ...snapshot, positions } }).reason, "MAX_CONCURRENT_POSITIONS_REACHED");
  assert.equal(run({ snapshot: { ...snapshot, positions: [{ magic: 62026001, stopRiskStatus: "UNKNOWN" }] },
    riskState: { ...riskState, openRiskCurrency: 0 } }).reason, "OPEN_OR_PENDING_RISK_UNVERIFIED");
});

test("sizes volume downward to broker steps and never exceeds the aggregate risk budget", () => {
  const result = run({ snapshot: { ...snapshot, equity: 1000 } });
  assert.equal(result.admitted, true);
  assert.equal(result.command.volume, 0.02);
  assert.ok(result.audit.reservedRiskCurrency <= 5);
  assert.equal(run({ snapshot: { ...snapshot, equity: 1 } }).reason, "RISK_BUDGET_BELOW_MINIMUM_LOT");
});


test("website DEMO policy cannot be loosened above the configured 0.50% entry and 2% daily-loss caps", () => {
  assert.equal(run({ config: { ...config, riskPercent: 0.51 } }).reason, "SAFE_DEMO_POLICY_REQUIRED");
  assert.equal(run({ config: { ...config, dailyLossLimitPercent: 2.01 } }).reason, "SAFE_DEMO_POLICY_REQUIRED");
  assert.equal(run({ config: { ...config, maxSpreadPoints: 8.01 } }).reason, "SAFE_DEMO_POLICY_REQUIRED");
});


test("pending bot orders reserve risk and consume an exposure slot", () => {
  const pending = {
    ticket: "9001", magic: 62026001,
    stopRiskStatus: "VERIFIED", stopRiskAccountCurrency: 10
  };
  assert.equal(run({
    snapshot: { ...snapshot, pendingOrders: [pending] },
    riskState: { ...riskState, openRiskCurrency: 10 }
  }).audit.pendingOrders, 1);
  assert.equal(run({
    snapshot: { ...snapshot, pendingOrders: [pending] },
    riskState: { ...riskState, openRiskCurrency: 0 }
  }).reason, "OPEN_RISK_SNAPSHOT_MISMATCH");
  const full = Array.from({ length: 15 }, (_, i) => ({
    ...pending, ticket: String(i + 1)
  }));
  assert.equal(run({
    snapshot: { ...snapshot, pendingOrders: full },
    riskState: { ...riskState, openRiskCurrency: 150 }
  }).reason, "MAX_CONCURRENT_POSITIONS_REACHED");
});

test("stale snapshots, non-tradeable symbols and broker minimum stop distances fail closed", () => {
  assert.equal(run({ snapshot: { ...snapshot, timestamp: new Date(nowMs - 6000).toISOString() } }).reason,
    "FRESH_USD_DEMO_SNAPSHOT_REQUIRED");
  assert.equal(run({ snapshot: { ...snapshot, symbols: [{ ...snapshot.symbols[0], tradeMode: 3 }] } }).reason,
    "BROKER_SYMBOL_SPEC_UNAVAILABLE");
  assert.equal(run({ snapshot: { ...snapshot, symbols: [{ ...snapshot.symbols[0], stopsLevelPoints: 300 }] } }).reason,
    "BROKER_MINIMUM_STOPS_DISTANCE_NOT_MET");
});
