import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { evaluateMt5MarketRiskGate, loadConfiguredIndependentEvidence, loadConfiguredIndependentEvidenceBundle } from "../lib/mt5-market-risk-gate.js";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const SECRET = "tiger-scheme-independent-evidence-secret-32chars";
const env = {
  MT5_INDEPENDENT_EVIDENCE_URL: "https://evidence.example.test/v1/mt5",
  MT5_INDEPENDENT_EVIDENCE_API_TOKEN: "server-only-token",
  MT5_INDEPENDENT_EVIDENCE_HMAC_SECRET: SECRET,
  MT5_INDEPENDENT_EVIDENCE_SOURCES: "PROVIDER_ALPHA,PROVIDER_BRAVO,PROVIDER_CHARLIE"
};

function payload(overrides = {}) {
  return {
    schema: "YT_INDEPENDENT_EVIDENCE_V1",
    completeness: "COMPLETE",
    instrument: "XAUUSD",
    checkedAt: new Date(NOW).toISOString(),
    evidence: [
      { source: "PROVIDER_ALPHA", category: "sentiment", direction: "NEUTRAL", confidence: 80, asOf: new Date(NOW).toISOString() },
      { source: "PROVIDER_BRAVO", category: "news", direction: "NEUTRAL", confidence: 85, asOf: new Date(NOW).toISOString() },
      { source: "PROVIDER_CHARLIE", category: "fundamental", direction: "NEUTRAL", confidence: 75, asOf: new Date(NOW).toISOString() }
    ],
    newsRisk: { status: "CLEAR", completeness: "COMPLETE", checkedAt: new Date(NOW).toISOString(), sources: ["PROVIDER_ALPHA"] },
    calendarRisk: { status: "CLEAR", completeness: "COMPLETE", checkedAt: new Date(NOW).toISOString(), sources: ["PROVIDER_BRAVO"] },
    ...overrides
  };
}

function signedResponse(value) {
  const signedPayload = JSON.stringify(value);
  const signature = createHmac("sha256", SECRET).update(signedPayload, "utf8").digest("hex");
  return {
    ok: true,
    headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
    json: async () => ({ signedPayload, signature })
  };
}

test("independent evidence adapter accepts only complete signed allowlisted source envelopes", async () => {
  let request;
  const evidence = await loadConfiguredIndependentEvidence({
    instrument: "XAUUSD", now: NOW, env,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return signedResponse(payload());
    }
  });
  assert.equal(request.url, env.MT5_INDEPENDENT_EVIDENCE_URL);
  assert.equal(request.options.headers.Authorization, "Bearer server-only-token");
  assert.equal(evidence.length, 3);
  assert.deepEqual(evidence.map(item => item.source), ["PROVIDER_ALPHA", "PROVIDER_BRAVO", "PROVIDER_CHARLIE"]);
  assert.ok(evidence.every(item => item.adapterVerified === true));
});

test("independent evidence adapter rejects invalid HMAC signatures", async () => {
  const evidence = await loadConfiguredIndependentEvidence({
    instrument: "XAUUSD", now: NOW, env,
    fetchImpl: async () => ({
      ...signedResponse(payload()),
      json: async () => ({ signedPayload: JSON.stringify(payload()), signature: "0".repeat(64) })
    })
  });
  assert.deepEqual(evidence, []);
});

test("independent evidence adapter rejects incomplete, stale and wrong-instrument envelopes", async () => {
  for (const value of [
    payload({ completeness: "PARTIAL" }),
    payload({ checkedAt: new Date(NOW - 61_000).toISOString() }),
    payload({ instrument: "EURUSD" }),
    payload({ evidence: payload().evidence.slice(0, 2) })
  ]) {
    const evidence = await loadConfiguredIndependentEvidence({
      instrument: "XAUUSD", now: NOW, env,
      fetchImpl: async () => signedResponse(value)
    });
    assert.deepEqual(evidence, []);
  }
});

test("independent evidence adapter rejects unallowlisted, duplicate and stale source evidence", async () => {
  const base = payload();
  const cases = [
    { ...base, evidence: base.evidence.map((item, i) => i === 2 ? { ...item, source: "UNKNOWN_SOURCE" } : item) },
    { ...base, evidence: base.evidence.map(item => ({ ...item, source: "PROVIDER_ALPHA" })) },
    { ...base, evidence: base.evidence.map((item, i) => i === 1 ? { ...item, asOf: new Date(NOW - 301_000).toISOString() } : item) }
  ];
  for (const value of cases) {
    const evidence = await loadConfiguredIndependentEvidence({
      instrument: "XAUUSD", now: NOW, env,
      fetchImpl: async () => signedResponse(value)
    });
    assert.deepEqual(evidence, []);
  }
});

test("independent evidence adapter fails closed when server credentials or HTTPS are missing", async () => {
  assert.deepEqual(await loadConfiguredIndependentEvidence({ instrument: "XAUUSD", now: NOW, env: {} }), []);
  assert.deepEqual(await loadConfiguredIndependentEvidence({
    instrument: "XAUUSD", now: NOW,
    env: { ...env, MT5_INDEPENDENT_EVIDENCE_URL: "http://evidence.example.test" }
  }), []);
});

test("signed provider supplies complete fresh news and calendar clearance for both MT5 paths", async () => {
  const bundle = await loadConfiguredIndependentEvidenceBundle({
    instrument: "XAUUSD", now: NOW, env,
    fetchImpl: async () => signedResponse(payload())
  });
  assert.equal(bundle.evidence.length, 3);
  assert.equal(bundle.newsRisk.status, "CLEAR");
  assert.equal(bundle.newsRisk.completeness, "COMPLETE");
  assert.equal(bundle.calendarRisk.status, "CLEAR");
  assert.equal(bundle.calendarRisk.completeness, "COMPLETE");
});

test("signed provider cannot clear stale, incomplete or unallowlisted news/calendar risk", async () => {
  const base = payload();
  const invalidRiskPayloads = [
    { ...base, newsRisk: { ...base.newsRisk, completeness: "PARTIAL" } },
    { ...base, calendarRisk: { ...base.calendarRisk, checkedAt: new Date(NOW - 61_000).toISOString() } },
    { ...base, newsRisk: { ...base.newsRisk, sources: ["UNKNOWN_SOURCE"] } }
  ];
  for (const value of invalidRiskPayloads) {
    const bundle = await loadConfiguredIndependentEvidenceBundle({
      instrument: "XAUUSD", now: NOW, env,
      fetchImpl: async () => signedResponse(value)
    });
    assert.deepEqual(bundle, { evidence: [], newsRisk: null, calendarRisk: null });
  }
});

test("shared MT5 gate may use signed complete news and calendar clearance when built-in feeds are UNKNOWN", async () => {
  const result = await evaluateMt5MarketRiskGate({
    accountRef: "8a6f0e0e-4c7e-4f0d-ae5f-5a8e2f1d3c44",
    accountMode: "DEMO", instrument: "EURUSD", direction: "BUY", confidence: 90,
    signalAsOf: new Date(NOW - 1000).toISOString(), bid: 1.10000, ask: 1.10010,
    quoteAsOf: new Date(NOW).toISOString(), riskReward: 2, now: NOW,
    env: { ...env, SCALPING_MAX_SPREAD_BPS: "10" },
    getNewsRisk: async () => ({ status: "UNKNOWN", provider: "GDELT", checkedAt: new Date(NOW).toISOString() }),
    getCalendarRisk: async () => ({ status: "UNKNOWN", provider: "BIQUOTE", checkedAt: new Date(NOW).toISOString() }),
    getIndependentEvidence: args => loadConfiguredIndependentEvidenceBundle({
      ...args, env, fetchImpl: async () => signedResponse(payload({ instrument: "EURUSD" }))
    })
  });
  assert.equal(result.decision, "ALLOW", JSON.stringify(result));
  assert.equal(result.allowEntries, true);
  assert.equal(result.sources.news.provider, "SIGNED_INDEPENDENT_EVIDENCE_FEED");
  assert.equal(result.sources.calendar.provider, "SIGNED_INDEPENDENT_EVIDENCE_FEED");
  assert.equal(result.executionAuthorized, false);
});

test("a built-in news blackout cannot be overridden by a signed provider clearance", async () => {
  const result = await evaluateMt5MarketRiskGate({
    accountRef: "8a6f0e0e-4c7e-4f0d-ae5f-5a8e2f1d3c44",
    accountMode: "DEMO", instrument: "EURUSD", direction: "BUY", confidence: 90,
    signalAsOf: new Date(NOW - 1000).toISOString(), bid: 1.10000, ask: 1.10010,
    quoteAsOf: new Date(NOW).toISOString(), riskReward: 2, now: NOW,
    env: { ...env, SCALPING_MAX_SPREAD_BPS: "10" },
    getNewsRisk: async () => ({ status: "BLACKOUT", provider: "GDELT", checkedAt: new Date(NOW).toISOString() }),
    getCalendarRisk: async () => ({ status: "UNKNOWN", provider: "BIQUOTE", checkedAt: new Date(NOW).toISOString() }),
    getIndependentEvidence: args => loadConfiguredIndependentEvidenceBundle({
      ...args, env, fetchImpl: async () => signedResponse(payload())
    })
  });
  assert.equal(result.decision, "BLOCK");
  assert.equal(result.allowEntries, false);
  assert.ok(result.reasons.includes("ADVERSE_NEWS_BLACKOUT"));
});

test("a signed independent news blackout cannot be overridden by built-in CLEAR", async () => {
  const value = payload({ instrument: "EURUSD", newsRisk: {
    status: "BLACKOUT", completeness: "COMPLETE",
    checkedAt: new Date(NOW).toISOString(), sources: ["PROVIDER_ALPHA"]
  }});
  const result = await evaluateMt5MarketRiskGate({
    accountRef: "8a6f0e0e-4c7e-4f0d-ae5f-5a8e2f1d3c44",
    accountMode: "DEMO", instrument: "EURUSD", direction: "BUY", confidence: 90,
    signalAsOf: new Date(NOW - 1000).toISOString(), bid: 1.10000, ask: 1.10010,
    quoteAsOf: new Date(NOW).toISOString(), riskReward: 2, now: NOW,
    env: { ...env, SCALPING_MAX_SPREAD_BPS: "10" },
    getNewsRisk: async () => ({ status: "CLEAR", provider: "BUILT_IN_NEWS", checkedAt: new Date(NOW).toISOString() }),
    getCalendarRisk: async () => ({ status: "CLEAR", provider: "BUILT_IN_CALENDAR", checkedAt: new Date(NOW).toISOString() }),
    getIndependentEvidence: args => loadConfiguredIndependentEvidenceBundle({
      ...args, env, fetchImpl: async () => signedResponse(value)
    })
  });
  assert.equal(result.decision, "BLOCK");
  assert.equal(result.allowEntries, false);
  assert.ok(result.reasons.includes("ADVERSE_NEWS_BLACKOUT"));
});
