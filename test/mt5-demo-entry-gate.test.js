import test from "node:test";
import assert from "node:assert/strict";
import { evaluateMt5DemoEntryGate } from "../lib/mt5-demo-entry-gate.js";

const nowMs = 1_800_000_000_000;
const base = {
  accountRef: "demo-account-123", expectedAccountRef: "demo-account-123",
  accountMode: "DEMO", terminalConnected: true, brokerConnected: true,
  terminalTradeAllowed: true, mqlTradeAllowed: true, accountTradeAllowed: true,
  expertTradeAllowed: true, killSwitchActive: false, botRunning: true,
  strategySignal: "BUY",
  quote: { bid: 100, ask: 100.02, asOf: new Date(nowMs).toISOString(), tradeAllowed: true },
  quoteMaxAgeMs: 1500, nowMs,
  openBotPositions: 0, pendingBotOrders: 0, maxOpenPositions: 15,
  proposedRiskUsd: 2, remainingDailyRiskUsd: 10,
  portfolioRiskUsd: 5, maxPortfolioRiskUsd: 20
};

test("allows only a fully verified DEMO entry within position and risk caps", () => {
  const result = evaluateMt5DemoEntryGate(base);
  assert.equal(result.authorized, true);
  assert.deepEqual(result.reasons, []);
  assert.equal(result.maxOpenPositions, 15);
});

test("fails closed for REAL, identity mismatch, disconnected broker and any trading permission denial", () => {
  for (const overrides of [
    { accountMode: "REAL" },
    { accountRef: "other-account" },
    { brokerConnected: false },
    { terminalTradeAllowed: false },
    { mqlTradeAllowed: false },
    { accountTradeAllowed: false },
    { expertTradeAllowed: false }
  ]) {
    const result = evaluateMt5DemoEntryGate({ ...base, ...overrides });
    assert.equal(result.authorized, false);
  }
});

test("requires an explicitly released kill switch and a running bot", () => {
  assert.ok(evaluateMt5DemoEntryGate({ ...base, killSwitchActive: true }).reasons.includes("KILL_SWITCH_ACTIVE"));
  assert.ok(evaluateMt5DemoEntryGate({ ...base, killSwitchActive: undefined }).reasons.includes("KILL_SWITCH_ACTIVE"));
  assert.ok(evaluateMt5DemoEntryGate({ ...base, botRunning: false }).reasons.includes("BOT_NOT_RUNNING"));
});

test("requires a fresh executable quote and a valid strategy signal", () => {
  assert.ok(evaluateMt5DemoEntryGate({ ...base, quote: { ...base.quote, asOf: new Date(nowMs - 1501).toISOString() } }).reasons.includes("QUOTE_STALE_OR_NOT_TRADEABLE"));
  assert.ok(evaluateMt5DemoEntryGate({ ...base, quote: { ...base.quote, tradeAllowed: false } }).reasons.includes("QUOTE_STALE_OR_NOT_TRADEABLE"));
  assert.ok(evaluateMt5DemoEntryGate({ ...base, strategySignal: "WAIT" }).reasons.includes("NO_VALID_STRATEGY_SIGNAL"));
});

test("hard caps concurrent bot positions at 15, even if caller requests a higher cap", () => {
  const allowed = evaluateMt5DemoEntryGate({ ...base, openBotPositions: 14, maxOpenPositions: 99 });
  const blocked = evaluateMt5DemoEntryGate({ ...base, openBotPositions: 15, maxOpenPositions: 99 });
  assert.equal(allowed.authorized, true);
  assert.equal(allowed.maxOpenPositions, 15);
  assert.ok(blocked.reasons.includes("MAX_CONCURRENT_POSITIONS_REACHED"));
});

test("counts pending bot orders toward the hard 15-exposure cap", () => {
  const allowed = evaluateMt5DemoEntryGate({
    ...base, openBotPositions: 14, pendingBotOrders: 0
  });
  const blocked = evaluateMt5DemoEntryGate({
    ...base, openBotPositions: 14, pendingBotOrders: 1
  });
  assert.equal(allowed.authorized, true);
  assert.equal(allowed.totalBotExposure, 14);
  assert.equal(blocked.authorized, false);
  assert.equal(blocked.totalBotExposure, 15);
  assert.ok(blocked.reasons.includes("MAX_CONCURRENT_POSITIONS_REACHED"));
});

test("fails closed when pending-order inventory is missing or invalid", () => {
  const { pendingBotOrders, ...missing } = base;
  const absent = evaluateMt5DemoEntryGate(missing);
  const malformed = evaluateMt5DemoEntryGate({ ...base, pendingBotOrders: -1 });
  assert.equal(absent.authorized, false);
  assert.equal(malformed.authorized, false);
  assert.ok(absent.reasons.includes("MAX_CONCURRENT_POSITIONS_REACHED"));
  assert.ok(malformed.reasons.includes("MAX_CONCURRENT_POSITIONS_REACHED"));
});

test("blocks entries that exceed daily or portfolio risk budgets", () => {
  assert.ok(evaluateMt5DemoEntryGate({ ...base, proposedRiskUsd: 11 }).reasons.includes("DAILY_RISK_BUDGET_EXCEEDED"));
  assert.ok(evaluateMt5DemoEntryGate({ ...base, portfolioRiskUsd: 19 }).reasons.includes("PORTFOLIO_RISK_BUDGET_EXCEEDED"));
});

test("does not submit or mutate orders; it only returns admission decision", () => {
  const input = structuredClone(base);
  const before = structuredClone(input);
  const result = evaluateMt5DemoEntryGate(input);
  assert.equal(result.authorized, true);
  assert.deepEqual(input, before);
});
