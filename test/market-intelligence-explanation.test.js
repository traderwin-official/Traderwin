import test from "node:test";
import assert from "node:assert/strict";
import { explainMarketDecision } from "../lib/market-intelligence-explanation.js";

test("explains stale data separately from missing evidence", () => {
  const stale = explainMarketDecision({ direction:"WAIT", reasons:["STALE_OR_INVALID_EVIDENCE","QUOTE_NOT_FRESH"] });
  const missing = explainMarketDecision({ direction:"WAIT", reasons:["MISSING_LIQUIDITY_CONFIRMATION","INSUFFICIENT_INDEPENDENT_SOURCES"] });
  assert.equal(stale.primaryCategory,"STALE_DATA");
  assert.equal(missing.primaryCategory,"MISSING_EVIDENCE");
  assert.match(stale.blockers[0].explanation,/stale|future-dated/i);
  assert.match(missing.blockers[0].nextAction,/independently verified/i);
});

test("explains conflicting direction independently from missing inputs", () => {
  const result = explainMarketDecision({ direction:"WAIT", reasons:["SIGNAL_CONFLICT_OR_WEAK_AGREEMENT","NO_DIRECTIONAL_EDGE"] });
  assert.equal(result.primaryCategory,"CONFLICTING_DIRECTION");
  assert.ok(result.blockers.every(item=>item.category==="CONFLICTING_DIRECTION"));
});

test("explains entry trigger and risk vetoes as distinct WAIT causes", () => {
  const entry = explainMarketDecision({ direction:"WAIT", reasons:["ENTRY_TRIGGER_NOT_CONFIRMED","ENTRY_CANDLE_NOT_CLOSED"] });
  const risk = explainMarketDecision({ direction:"WAIT", reasons:["SPREAD_TOO_WIDE","RISK_REWARD_BELOW_MINIMUM"] });
  assert.equal(entry.primaryCategory,"ENTRY_NOT_CONFIRMED");
  assert.equal(risk.primaryCategory,"RISK_OR_MARKET_BLOCK");
});

test("reports a confirmed candidate as ready for risk review, never as execution authorization", () => {
  const result = explainMarketDecision({ direction:"BUY", reasons:[], risk:{entryTriggerConfirmed:true} });
  assert.equal(result.status,"READY_FOR_RISK_REVIEW");
  assert.equal(result.primaryCategory,"ENTRY_CONFIRMED");
  assert.equal(result.entryTriggerConfirmed,true);
  assert.equal(result.executionAuthorized,false);
  assert.match(result.summary,/not broker authorization/i);
});

test("keeps UNKNOWN news clearance as a missing-evidence WAIT", () => {
  const result = explainMarketDecision({ direction:"WAIT", reasons:["NEWS_STATUS_NOT_VERIFIED"] });
  assert.equal(result.primaryCategory,"MISSING_EVIDENCE");
  assert.match(result.blockers[0].explanation,/UNKNOWN/i);
});
