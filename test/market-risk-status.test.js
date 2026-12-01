import test from "node:test";
import assert from "node:assert/strict";
import { combineMarketRiskStatus } from "../lib/market-risk-status.js";

test("combined market risk is CLEAR only when both independent feeds are clear", () => {
  assert.equal(combineMarketRiskStatus("CLEAR", "CLEAR"), "CLEAR");
  assert.equal(combineMarketRiskStatus("CLEAR", "UNKNOWN"), "UNKNOWN");
  assert.equal(combineMarketRiskStatus("UNKNOWN", "CLEAR"), "UNKNOWN");
  assert.equal(combineMarketRiskStatus("UNAVAILABLE", "CLEAR"), "UNKNOWN");
  assert.equal(combineMarketRiskStatus("BLACKOUT", "CLEAR"), "BLACKOUT");
  assert.equal(combineMarketRiskStatus("CLEAR", "BLACKOUT"), "BLACKOUT");
  assert.equal(combineMarketRiskStatus(null, null), "UNKNOWN");
});
