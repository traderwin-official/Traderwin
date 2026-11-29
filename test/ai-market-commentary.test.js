import test from "node:test";
import assert from "node:assert/strict";
import { generateAiMarketCommentary } from "../lib/ai-market-commentary.js";

const base = {
  instrument: "XAUUSD",
  timeframe: "M1",
  candidate: { direction: "BUY", confidence: 82, explanation: "Technical candidate only." },
  tradePlan: { status: "INDICATIVE_ONLY", entry: 2300, stopLoss: 2295 },
  researchSummary: { instrument: "XAUUSD", technical: { candidateDirection: "BUY" } },
  marketIntelligence: {
    direction: "WAIT",
    decision: "WAIT",
    confidence: 0,
    reasons: ["NEWS_STATUS_NOT_VERIFIED"],
    waitExplanation: {status:"WAIT",primaryCategory:"MISSING_EVIDENCE",summary:"WAIT — news/calendar clearance is UNKNOWN.",blockers:[{code:"NEWS_STATUS_NOT_VERIFIED",category:"MISSING_EVIDENCE",explanation:"News/calendar clearance is UNKNOWN.",nextAction:"Obtain a complete, timestamped clearance source."}],executionAuthorized:false},
    executionAuthorized: false
  }
};

test("AI commentary is disabled by default and makes no provider call", async () => {
  let called = false;
  const result = await generateAiMarketCommentary(base, {
    env: {},
    generateTextImpl: async () => { called = true; return { text: "unexpected" }; }
  });
  assert.equal(result.status, "DISABLED");
  assert.equal(called, false);
});

test("AI commentary explains WAIT without changing the deterministic gate", async () => {
  let request;
  const result = await generateAiMarketCommentary(base, {
    env: { AI_MARKET_ANALYST_ENABLED: "true", AI_GATEWAY_MODEL: "alibaba/qwen3.7-flash" },
    now: () => new Date("2026-11-28T12:00:00.000Z"),
    generateTextImpl: async input => {
      request = input;
      return {
        text: "WAIT: news clearance is unverified. No entry is authorized.",
        usage: { inputTokens: 120, outputTokens: 18, totalTokens: 138 }
      };
    }
  });
  assert.equal(request.model, "alibaba/qwen3.7-flash");
  assert.match(request.prompt, /Authoritative gate direction: WAIT/);
  assert.match(request.prompt, /MISSING_EVIDENCE/);
  assert.match(request.prompt, /Obtain a complete, timestamped clearance source/);
  assert.match(request.system, /waitExplanation as the authoritative human-readable explanation/);
  assert.match(request.system, /Do not suggest BUY or SELL/);
  assert.equal(result.status, "READY");
  assert.equal(result.gateDirection, "WAIT");
  assert.equal(result.gateDecision, "WAIT");
  assert.equal(result.executionAuthorized, false);
  assert.equal(result.generatedAt, "2026-11-28T12:00:00.000Z");
  assert.equal(result.usage.totalTokens, 138);
  assert.match(result.narrative, /^WAIT:/);
});

test("AI commentary rejects invalid model identifiers without calling the provider", async () => {
  let called = false;
  const result = await generateAiMarketCommentary(base, {
    env: { AI_MARKET_ANALYST_ENABLED: "true", AI_GATEWAY_MODEL: "not-a-model" },
    generateTextImpl: async () => { called = true; return { text: "x" }; }
  });
  assert.equal(result.status, "UNAVAILABLE");
  assert.equal(result.reason, "AI_MODEL_CONFIGURATION_INVALID");
  assert.equal(called, false);
});

test("AI provider failures fail closed and do not fail the market analysis", async () => {
  const result = await generateAiMarketCommentary(base, {
    env: { AI_MARKET_ANALYST_ENABLED: "true" },
    generateTextImpl: async () => { throw new Error("provider error"); }
  });
  assert.equal(result.status, "UNAVAILABLE");
  assert.equal(result.reason, "AI_PROVIDER_UNAVAILABLE");
});

test("AI commentary strips HTML and caps generated narrative length", async () => {
  const result = await generateAiMarketCommentary(base, {
    env: { AI_MARKET_ANALYST_ENABLED: "true" },
    generateTextImpl: async () => ({ text: "<script>alert(1)</script>" + "x".repeat(2000) })
  });
  assert.equal(result.status, "READY");
  assert.equal(result.narrative.includes("<script>"), false);
  assert.ok(result.narrative.length <= 1400);
  assert.equal(result.executionAuthorized, false);
});
