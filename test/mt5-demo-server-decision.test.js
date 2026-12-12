import test from "node:test";
import assert from "node:assert/strict";
import { buildMt5DemoServerDecision } from "../lib/mt5-demo-server-decision.js";

const nowMs = 1_800_000_000_000;
const binding = {
  accountRef: "12345678-1234-4234-8234-123456789012",
  accountMode: "DEMO", brokerLogin: "12345678", brokerServer: "Broker-Demo"
};
const quoteAt = nowMs - 100;
const candles = [{ epoch: Math.floor(quoteAt / 1000) - 60, open: 2649, high: 2650, low: 2648, close: 2649.5 }];
const symbol = {
  symbol: "XAUUSD", bid: 2650.10, ask: 2650.12, quoteTimeMsc: quoteAt,
  m1Candles: candles, m5Candles: candles, m15Candles: candles,
  h1Candles: candles, h4Candles: candles
};
const snapshot = {
  accountRef: binding.accountRef, accountMode: "DEMO", accountCurrency: "USD",
  timestamp: new Date(nowMs).toISOString(), symbols: [symbol]
};
const analysis = {
  direction: "BUY", instrument: "XAUUSD", entry: 2650.12,
  stopLoss: 2648.12, takeProfit: 2654.12, riskReward: 2,
  confidence: 80, signalAsOf: new Date(quoteAt).toISOString(), signalCandleEpoch: Math.floor(nowMs / 1000) - 60,
  marketDataSource: "MT5", brokerAccountRef: binding.accountRef,
  reason: "LIQUIDITY_SWEEP_CONTINUATION_CONFIRMED",
  indicators: { higherTimeframes: { M15: { direction: "BUY" }, H1: { direction: "BUY" }, H4: { direction: "BUY" } } }
};
const gate = {
  decision: "ALLOW", allowEntries: true, accountMode: "DEMO",
  instrument: "XAUUSD", executionAuthorized: false,
  marketIntelligence: { direction: "BUY" }, expiresAtUnix: Math.floor(nowMs / 1000) + 5
};
const build = (overrides = {}) => buildMt5DemoServerDecision({
  binding, snapshot, instrument: "XAUUSD", now: () => nowMs,
  analyse: () => analysis, evaluateGate: async () => gate, ...overrides
});

test("builds a non-authorizing DEMO decision through the shared strategy and independent market gate", async () => {
  const result = await build();
  assert.equal(result.status, "DECISION");
  assert.equal(result.direction, "BUY");
  assert.equal(result.executionReady, true);
  assert.equal(result.executionAuthorized, false);
  assert.equal(result.strategyVersion, "SHARED_SCALPING_ENGINE_V1");
});

test("returns WAIT when paired account, USD snapshot, candle set or quote is not trustworthy", async () => {
  assert.equal((await build({ binding: { ...binding, accountMode: "REAL" } })).reason,
    "FRESH_PAIRED_USD_DEMO_SNAPSHOT_REQUIRED");
  assert.equal((await build({ snapshot: { ...snapshot, accountCurrency: "KES" } })).reason,
    "FRESH_PAIRED_USD_DEMO_SNAPSHOT_REQUIRED");
  assert.equal((await build({ snapshot: { ...snapshot, symbols: [{ ...symbol, h4Candles: undefined }] } })).reason,
    "COMPLETE_M1_M5_M15_H1_H4_HISTORY_REQUIRED");
  assert.equal((await build({ snapshot: { ...snapshot, symbols: [{ ...symbol, quoteTimeMsc: nowMs - 5000 }] } })).reason,
    "BROKER_QUOTE_STALE");
});

test("returns WAIT for strategy conflict, market gate denial, or gate direction mismatch", async () => {
  assert.equal((await build({ analyse: () => ({ direction: "WAIT", reason: "LIQUIDITY_SWEEP_CONTINUATION_NOT_CONFIRMED" }) })).reason,
    "LIQUIDITY_SWEEP_CONTINUATION_NOT_CONFIRMED");
  assert.equal((await build({ evaluateGate: async () => ({ ...gate, decision: "BLOCK", reasons: ["NEWS_RISK_HIGH"] }) })).reason,
    "NEWS_RISK_HIGH");
  assert.equal((await build({ evaluateGate: async () => ({ ...gate, marketIntelligence: { direction: "SELL" } }) })).reason,
    "MARKET_INTELLIGENCE_CLEARANCE_UNVERIFIED");
});

test("returns WAIT if independent market intelligence is unavailable or malformed", async () => {
  assert.equal((await build({ evaluateGate: async () => { throw new Error("provider offline"); } })).reason,
    "INDEPENDENT_MARKET_RISK_GATE_UNAVAILABLE");
  assert.equal((await build({ evaluateGate: async () => ({ ...gate, expiresAtUnix: Math.floor(nowMs / 1000) + 90 }) })).reason,
    "MARKET_INTELLIGENCE_CLEARANCE_UNVERIFIED");
});

test("normalizes broker-prefixed gold symbols without deleting ordinary letters", async () => {
  const brokerSymbol = { ...symbol, symbol: "frx.XAUUSD" };
  const result = await build({
    instrument: "frx.XAUUSD",
    snapshot: { ...snapshot, symbols: [brokerSymbol] },
    analyse: () => ({ ...analysis, instrument: "frx.XAUUSD" }),
    evaluateGate: async () => ({ ...gate, instrument: "frx.XAUUSD" })
  });
  assert.equal(result.status, "DECISION");
  assert.equal(result.direction, "BUY");
});
