import test from "node:test";
import assert from "node:assert/strict";
import { evaluateMt5DemoAccountGuards } from "../lib/mt5-demo-account-guards.js";

const base = {
  accountMode: "DEMO", accountRef: "demo-1", expectedAccountRef: "demo-1",
  accountCurrency: "USD", dayKey: "2026-12-03", expectedDayKey: "2026-12-03",
  dayStartBalance: 1000, currentEquity: 1000,
  botFloatingProfitUsd: 0, peakBotFloatingProfitUsd: 0
};

test("daily loss budget uses day-start balance and current equity", () => {
  const r = evaluateMt5DemoAccountGuards({ ...base, currentEquity: 850 });
  assert.equal(r.daily.dailyLossLimitUsd, 200);
  assert.equal(r.daily.dailyLossUsd, 150);
  assert.equal(r.daily.remainingDailyLossUsd, 50);
  assert.equal(r.allowNewEntries, true);
});

test("20 percent daily drawdown halts entries and requests bot-position liquidation", () => {
  const r = evaluateMt5DemoAccountGuards({ ...base, currentEquity: 800 });
  assert.equal(r.haltBot, true);
  assert.equal(r.allowNewEntries, false);
  assert.equal(r.closeBotPositionsRequired, true);
  assert.ok(r.reasons.includes("DAILY_LOSS_LIMIT_REACHED"));
});

test("zero equity and zero free margin still trigger the day-start loss guard", () => {
  const r = evaluateMt5DemoAccountGuards({ ...base, currentEquity: 0 });
  assert.equal(r.valid, true);
  assert.equal(r.daily.limitReached, true);
  assert.equal(r.haltBot, true);
  assert.equal(r.allowNewEntries, false);
});

test("floating losses count toward daily limit before realization", () => {
  const r = evaluateMt5DemoAccountGuards({ ...base, currentEquity: 790 });
  assert.equal(r.daily.dailyLossUsd, 210);
  assert.equal(r.daily.limitReached, true);
});

test("portfolio guard arms at $20 peak and protects 80 percent", () => {
  const armed = evaluateMt5DemoAccountGuards({ ...base, botFloatingProfitUsd: 20 });
  assert.equal(armed.portfolio.armed, true);
  assert.equal(armed.portfolio.protectedProfitUsd, 16);
  assert.equal(armed.haltBot, false);
  const breached = evaluateMt5DemoAccountGuards({
    ...base, botFloatingProfitUsd: 15.99, peakBotFloatingProfitUsd: 20
  });
  assert.equal(breached.haltBot, true);
  assert.equal(breached.closeBotPositionsRequired, true);
  assert.ok(breached.reasons.includes("PORTFOLIO_PROTECTED_PROFIT_BREACHED"));
});

test("portfolio guard closes at the exact protected 80 percent floor", () => {
  const r = evaluateMt5DemoAccountGuards({
    ...base, botFloatingProfitUsd: 16, peakBotFloatingProfitUsd: 20
  });
  assert.equal(r.portfolio.protectedProfitUsd, 16);
  assert.equal(r.portfolio.floorBreached, true);
  assert.equal(r.haltBot, true);
  assert.equal(r.closeBotPositionsRequired, true);
});

test("portfolio guard does not close while floating profit remains above its protected floor", () => {
  const r = evaluateMt5DemoAccountGuards({
    ...base, botFloatingProfitUsd: 16.01, peakBotFloatingProfitUsd: 20
  });
  assert.equal(r.portfolio.floorBreached, false);
  assert.equal(r.haltBot, false);
  assert.equal(r.allowNewEntries, true);
});

test("portfolio peak is monotonic on retracement", () => {
  const r = evaluateMt5DemoAccountGuards({
    ...base, botFloatingProfitUsd: 17, peakBotFloatingProfitUsd: 24
  });
  assert.equal(r.portfolio.peakFloatingProfitUsd, 24);
  assert.ok(Math.abs(r.portfolio.protectedProfitUsd - 19.2) < 1e-10);
  assert.equal(r.portfolio.floorBreached, true);
});

test("fails closed for REAL, mismatched account, non-USD and invalid day baseline", () => {
  for (const overrides of [
    { accountMode: "REAL" }, { accountRef: "other" },
    { accountCurrency: "KES" }, { dayKey: "2026-12-02" }, { dayStartBalance: 0 }
  ]) {
    const r = evaluateMt5DemoAccountGuards({ ...base, ...overrides });
    assert.equal(r.valid, false);
    assert.equal(r.allowNewEntries, false);
    assert.equal(r.haltBot, true);
  }
});

test("does not mutate caller state and rejects malformed guard percentages", () => {
  const input = structuredClone(base);
  const before = structuredClone(input);
  assert.equal(evaluateMt5DemoAccountGuards(input).valid, true);
  assert.deepEqual(input, before);
  assert.equal(evaluateMt5DemoAccountGuards({ ...base, dailyLossLimitPct: 101 }).valid, false);
});
