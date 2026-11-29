import test from "node:test";
import assert from "node:assert/strict";
import { buildAnalystWaitDiagnostics } from "../lib/analyst-wait-diagnostics.js";

test("explains WAIT with source gaps and actionable evidence checks", () => {
  const result = buildAnalystWaitDiagnostics({
    marketIntelligence: {
      direction: "WAIT",
      reasons: ["INSUFFICIENT_INDEPENDENT_SOURCES", "NEWS_STATUS_NOT_VERIFIED", "SPREAD_DATA_UNAVAILABLE"],
      acceptedEvidence: [{ source: "DERIV", category: "technical" }],
      categories: ["technical"],
      audit: {
        requiredCategories: ["technical", "multi_timeframe", "price_action", "liquidity"],
        missingCategories: ["multi_timeframe", "price_action", "liquidity"],
        minimumIndependentSources: 3,
        rejectedEvidence: {staleOrInvalidTimestamp:2,untrusted:1},
        freshness: {newestAgeMs:1000,oldestAgeMs:90000,maxAgeMs:120000}
      }
    },
    multiTimeframeStatus: "CONFLICT",
    marketData: { quoteStatus: "FRESH", spreadBps: null },
    newsRisk: { status: "UNKNOWN" },
    calendarRisk: { status: "UNKNOWN" }
  });
  assert.equal(result.status, "BLOCKED_WAIT");
  assert.equal(result.direction, "WAIT");
  assert.equal(result.executionAuthorized, false);
  assert.ok(result.reasons.some(item => item.code === "INSUFFICIENT_INDEPENDENT_SOURCES"));
  assert.match(result.reasons.find(item => item.code === "NEWS_STATUS_NOT_VERIFIED").explanation, /UNKNOWN/);
  assert.equal(result.evidence.independentSourceCount, 1);
  assert.deepEqual(result.evidence.missingCategories, ["multi_timeframe", "price_action", "liquidity"]);
  assert.ok(result.reasons.some(item => item.code === "MULTI_TIMEFRAME_NOT_ALIGNED"));
  assert.equal(result.evidence.rejectedEvidence.staleOrInvalidTimestamp, 2);
  assert.equal(result.evidence.freshness.oldestAgeMs, 90000);
});

test("a gate pass remains research-only and requires a separate risk review", () => {
  const result = buildAnalystWaitDiagnostics({
    marketIntelligence: { direction: "BUY", reasons: [], acceptedEvidence: [], categories: [] },
    multiTimeframeStatus: "ALIGNED",
    marketData: { quoteStatus: "FRESH", spreadBps: 1 },
    newsRisk: { status: "CLEAR" },
    calendarRisk: { status: "CLEAR" }
  });
  assert.equal(result.status, "READY_FOR_SEPARATE_RISK_REVIEW");
  assert.equal(result.direction, "BUY");
  assert.equal(result.executionAuthorized, false);
});

test("a WAIT without reason codes remains blocked and is explicitly flagged", () => {
  const result = buildAnalystWaitDiagnostics({
    marketIntelligence: { direction: "WAIT", reasons: [], acceptedEvidence: [] }
  });
  assert.equal(result.status, "BLOCKED_WAIT");
  assert.equal(result.reasonCount, 1);
  assert.equal(result.reasons[0].code, "WAIT_REASON_UNAVAILABLE");
  assert.equal(result.executionAuthorized, false);
});
