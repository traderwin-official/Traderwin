import test from "node:test";
import assert from "node:assert/strict";
import { buildAnalystFinalDecision } from "../lib/analyst-final-decision.js";

const plan = {
  status: "INDICATIVE_ONLY", direction: "SELL", entry: 2300, stopLoss: 2303,
  takeProfit2: 2294, riskReward2: 2, entrySide: "BID",
  quoteAsOf: "2026-12-11T10:00:00.000Z"
};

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

test("SELL presents entry, stop-loss, final take-profit and reason", () => {
  const result = buildAnalystFinalDecision({
    direction: "SELL", tradePlan: plan,
    explanation: "Bearish continuation confirmed.",
    multiTimeframe: { status: "ALIGNED", signalDirection: "SELL", higherTimeframeDirection: "SELL" }
  });
  assert.equal(result.decision, "SELL");
  assert.equal(result.entry, 2300);
  assert.equal(result.stopLoss, 2303);
  assert.equal(result.takeProfit, 2294);
  assert.equal(result.riskReward, 2);
  assert.ok(result.reasons.includes("Bearish continuation confirmed."));
  assert.equal(result.executionAuthorized, false);
});

test("directional decision falls back to WAIT if levels are missing or mismatched", () => {
  assert.equal(buildAnalystFinalDecision({ direction: "BUY", tradePlan: plan }).decision, "WAIT");
  assert.equal(buildAnalystFinalDecision({ direction: "SELL", tradePlan: { ...plan, takeProfit2: null } }).decision, "WAIT");
});
