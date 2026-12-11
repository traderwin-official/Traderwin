import test from "node:test";
import assert from "node:assert/strict";
import { calculateMt5ProfitLock } from "../lib/mt5-profit-lock.js";
const base = { entryPrice: 100, takeProfit: 110, bid: 101, ask: 101.02, tickSize: 0.01, point: 0.01, stopsLevelPoints: 0, freezeLevelPoints: 0 };

test("BUY locks 70% of positive price movement immediately, below TP", () => {
  const r = calculateMt5ProfitLock({ ...base, direction: "BUY" });
  assert.equal(r.status, "MODIFY_REQUIRED"); assert.equal(r.proposedStopLoss, 100.7);
  assert.ok(r.proposedStopLoss > base.entryPrice && r.proposedStopLoss < base.takeProfit);
});
test("SELL uses broker direction and keeps stop between TP and entry", () => {
  const r = calculateMt5ProfitLock({ ...base, direction: "SELL", takeProfit: 90, bid: 98.98, ask: 99 });
  assert.equal(r.status, "MODIFY_REQUIRED"); assert.equal(r.proposedStopLoss, 99.3);
  assert.ok(r.proposedStopLoss < base.entryPrice && r.proposedStopLoss > 90);
});
test("profit growth ratchets BUY stop further forward without changing TP", () => {
  const first = calculateMt5ProfitLock({ ...base, direction: "BUY" });
  const next = calculateMt5ProfitLock({ ...base, direction: "BUY", bid: 102, ask: 102.02, currentStopLoss: first.proposedStopLoss });
  assert.equal(next.status, "MODIFY_REQUIRED"); assert.equal(next.proposedStopLoss, 101.4);
  assert.equal(next.takeProfit, base.takeProfit);
});
test("BUY retracement never loosens an existing lock", () => {
  const r = calculateMt5ProfitLock({ ...base, direction: "BUY", bid: 100.8, ask: 100.82, currentStopLoss: 100.7 });
  assert.equal(r.status, "UNCHANGED"); assert.equal(r.proposedStopLoss, 100.7);
});
test("SELL retracement never loosens an existing lock", () => {
  const r = calculateMt5ProfitLock({ ...base, direction: "SELL", takeProfit: 90, bid: 98.98, ask: 99, currentStopLoss: 99.3 });
  assert.equal(r.status, "UNCHANGED"); assert.equal(r.proposedStopLoss, 99.3);
});
test("no stop move before position becomes profitable", () => {
  const r = calculateMt5ProfitLock({ ...base, direction: "BUY", bid: 99.99, ask: 100.01 });
  assert.equal(r.status, "NOT_PROFITABLE");
});
test("waits if broker stop-distance rules would reject modification", () => {
  const r = calculateMt5ProfitLock({ ...base, direction: "BUY", stopsLevelPoints: 40 });
  assert.equal(r.status, "WAIT_BROKER_DISTANCE");
});
test("rejects an existing BUY stop at or beyond TP", () => {
  assert.throws(() => calculateMt5ProfitLock({
    ...base, direction: "BUY", currentStopLoss: 110
  }), TypeError);
  assert.throws(() => calculateMt5ProfitLock({
    ...base, direction: "BUY", currentStopLoss: 111
  }), TypeError);
});

test("rejects an existing SELL stop at or below TP", () => {
  assert.throws(() => calculateMt5ProfitLock({
    ...base, direction: "SELL", takeProfit: 90, currentStopLoss: 90
  }), TypeError);
  assert.throws(() => calculateMt5ProfitLock({
    ...base, direction: "SELL", takeProfit: 90, currentStopLoss: 89
  }), TypeError);
});

test("rejects invalid direction, TP geometry and lock percentages", () => {
  assert.throws(() => calculateMt5ProfitLock({ ...base, direction: "LONG" }), TypeError);
  assert.throws(() => calculateMt5ProfitLock({ ...base, direction: "BUY", takeProfit: 99 }), TypeError);
  assert.throws(() => calculateMt5ProfitLock({ ...base, direction: "BUY", lockPct: 100 }), TypeError);
});

test("waits when the broker freeze-level distance blocks a stop modification", () => {
  const r = calculateMt5ProfitLock({ ...base, direction: "BUY", freezeLevelPoints: 40 });
  assert.equal(r.status, "WAIT_BROKER_DISTANCE");
});

test("rejects a BUY stop already at or above the executable Bid", () => {
  assert.throws(() => calculateMt5ProfitLock({
    ...base, direction: "BUY", currentStopLoss: 101
  }), TypeError);
});

test("rejects a SELL stop already at or below the executable Ask", () => {
  assert.throws(() => calculateMt5ProfitLock({
    ...base, direction: "SELL", takeProfit: 90, currentStopLoss: 99
  }), TypeError);
});
