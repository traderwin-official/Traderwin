import test from "node:test";
import assert from "node:assert/strict";
import { buildAnalystFinalDecision } from "../lib/analyst-final-decision.js";

const plan = {
  status: "INDICATIVE_ONLY", direction: "SELL", entry: 2300, stopLoss: 2303,
  takeProfit2: 2294, riskReward2: 2, entrySide: "BID",
  quoteAsOf: "2026-12-11T10:00:00.000Z"
};
const marketQuality = {
  quoteStatus: "FRESH", approvalStatus: "APPROVED",
  multiTimeframeStatus: "ALIGNED", spreadBps: 2, maxSpreadBps: 8
};
const passedGate = "SIGNAL_READY_FOR_RISK_GATE";

test("WAIT has no fabricated prices and explains blocked evidence", () => {
  const result = buildAnalystFinalDecision({
    direction: "WAIT", tradePlan: { status: "NO_DIRECTIONAL_SETUP" },
    reasons: ["NEWS_STATUS_NOT_VERIFIED"],
    multiTimeframe: { status: "CONFLICT", signalDirection: "SELL", higherTimeframeDirection: "BUY" }
  });
  assert.equal(result.decision, "WAIT");
  assert.equal(result.entry, null);
  assert.equal(result.stopLoss, null);
  assert.equal(result.takeProfit, null);
  assert.ok(result.reasons.some(reason => reason.includes("NEWS_STATUS_NOT_VERIFIED")));
  assert.ok(result.reasons.some(reason => reason.includes("CONFLICT")));
  assert.equal(result.executionAuthorized, false);
});

test("SELL presents validated entry, stop-loss, final take-profit and reasons", () => {
  const result = buildAnalystFinalDecision({
    direction: "SELL", tradePlan: plan, marketQuality,
    marketGateDecision: passedGate, marketGateReasons: [],
    explanation: "Bearish continuation confirmed.",
    multiTimeframe: { status: "ALIGNED", signalDirection: "SELL", higherTimeframeDirection: "SELL" }
  });
  assert.equal(result.decision, "SELL");
  assert.equal(result.entry, 2300);
  assert.equal(result.stopLoss, 2303);
  assert.equal(result.takeProfit, 2294);
  assert.equal(result.riskReward, 2);
  assert.ok(result.reasons.includes("Bearish continuation confirmed."));
  assert.ok(result.reasons.some(reason => reason.includes("Spread 2.00 bps")));
  assert.equal(result.executionAuthorized, false);
});

test("BUY levels must be on the correct side of entry", () => {
  const result = buildAnalystFinalDecision({
    direction: "BUY",
    tradePlan: { ...plan, direction: "BUY", entry: 2300, stopLoss: 2297, takeProfit2: 2306, entrySide: "ASK" },
    marketQuality, marketGateDecision: passedGate, marketGateReasons: []
  });
  assert.equal(result.decision, "BUY");
  assert.equal(result.entry, 2300);
  assert.equal(result.stopLoss, 2297);
  assert.equal(result.takeProfit, 2306);
});

test("directional decision fails closed when any gate, level, RR or spread check fails", () => {
  const valid = { direction: "SELL", tradePlan: plan, marketQuality, marketGateDecision: passedGate };
  assert.equal(buildAnalystFinalDecision({ ...valid, direction: "BUY" }).decision, "WAIT");
  assert.equal(buildAnalystFinalDecision({ ...valid, tradePlan: { ...plan, takeProfit2: null } }).decision, "WAIT");
  assert.equal(buildAnalystFinalDecision({ ...valid, tradePlan: { ...plan, riskReward2: null } }).decision, "WAIT");
  assert.equal(buildAnalystFinalDecision({ ...valid, marketGateDecision: "NO_TRADE" }).decision, "WAIT");
  assert.equal(buildAnalystFinalDecision({ ...valid, marketQuality: { ...marketQuality, spreadBps: 9 } }).decision, "WAIT");
  assert.equal(buildAnalystFinalDecision({ ...valid, marketQuality: { ...marketQuality, quoteStatus: "AGING" } }).decision, "WAIT");
  assert.equal(buildAnalystFinalDecision({ ...valid, marketQuality: { ...marketQuality, approvalStatus: "BLOCKED" } }).decision, "WAIT");
  assert.equal(buildAnalystFinalDecision({ ...valid, marketQuality: { ...marketQuality, multiTimeframeStatus: "CONFLICT" } }).decision, "WAIT");
});
