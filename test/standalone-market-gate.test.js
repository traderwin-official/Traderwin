import test from "node:test";
import assert from "node:assert/strict";
import { createStandaloneMarketGateHandler } from "../handlers/bot-license/market-gate.js";
import { attestMarketEvidence } from "../lib/market-intelligence.js";
import { canonicalMt5RiskSymbol } from "../lib/mt5-market-risk-gate.js";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const license = {
  id: "license-1",
  product_code: "MT5_GOLD_LIFETIME",
  status: "ACTIVE",
  expires_at: null,
  bound_mt5_login: "12345678",
  bound_mt5_server: "Broker-Demo"
};
function createHandler(overrides = {}) {
  const db = {
    from() {
      const query = {
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () => ({ data: overrides.license === undefined ? license : overrides.license, error: null })
      };
      return query;
    }
  };
  return createStandaloneMarketGateHandler({
    createClientImpl: () => db,
    getNewsRisk: overrides.getNewsRisk || (async () => ({ status: "CLEAR", provider: "NEWS", checkedAt: new Date(NOW).toISOString() })),
    getCalendarRisk: overrides.getCalendarRisk || (async () => ({ status: "CLEAR", provider: "CALENDAR", checkedAt: new Date(NOW).toISOString() })),
    getGoldReference: overrides.getGoldReference || (async () => ({ status: "FRESH", provider: "XAUS", asOf: new Date(NOW).toISOString() })),
    compareGold: overrides.compareGold || (() => ({ status: "PASS", deviationBps: 2 })),
    ...(overrides.getIndependentEvidence ? { getIndependentEvidence: overrides.getIndependentEvidence } : {}),
    env: { VERCEL_ENV: "preview", DEMO_SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co", DEMO_SUPABASE_SERVICE_ROLE_KEY: "service-role-test", DEMO_SUPABASE_EXPECTED_PROJECT_REF: "abcdefghijklmnopqrst", SUPABASE_URL: "https://db.example", SUPABASE_SERVICE_ROLE_KEY: "production-service-role-test", ...(overrides.env || {}) },
    now: () => NOW
  });
}
function request(overrides = {}) {
  return {
    method: "POST",
    body: {
      licenseKey: "TW-AAAA-BBBB-CCCC-DDDD-EEEE-FFFF",
      mt5Login: "12345678",
      mt5Server: "Broker-Demo",
      instrument: "EURUSD",
      accountMode: "DEMO",
      bid: 1.1000,
      ask: 1.1001,
      direction: "BUY",
      confidence: 100,
      signalEpoch: Math.floor(NOW / 1000),
      riskReward: 1.5,
      quoteAgeMs: 250,
      ...overrides
    }
  };
}
function response() {
  return {
    statusCode: null,
    headers: {},
    payload: null,
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; }
  };
}

test("standalone gate still requires the full shared evidence standard after CLEAR risk sources", async () => {
  const res = response();
  await createHandler()(request(), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.allowEntries, false);
  assert.equal(res.payload.decision, "BLOCK");
  assert.equal(res.payload.executionAuthorized, false);
  assert.equal(res.payload.marketIntelligence.decision, "NO_TRADE");
  assert.ok(res.payload.reasons.includes("INSUFFICIENT_INDEPENDENT_SOURCES"));
  assert.equal(res.payload.expiresAtUnix, Math.floor(NOW / 1000) + 30);
  assert.equal(res.headers["Cache-Control"], "no-store, max-age=0");
});

test("UNKNOWN is not CLEAR and blocks standalone entries", async () => {
  const handler = createHandler({
    getNewsRisk: async () => ({ status: "UNKNOWN", checkedAt: new Date(NOW).toISOString() })
  });
  const res = response();
  await handler(request(), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.allowEntries, false);
  assert.equal(res.payload.decision, "BLOCK");
  assert.ok(res.payload.reasons.includes("NEWS_CLEARANCE_UNVERIFIED"));
});

test("blackout and stale source timestamps fail closed", async () => {
  const handler = createHandler({
    getNewsRisk: async () => ({ status: "BLACKOUT", checkedAt: new Date(NOW).toISOString() }),
    getCalendarRisk: async () => ({ status: "CLEAR", checkedAt: new Date(NOW - 120_000).toISOString() })
  });
  const res = response();
  await handler(request(), res);
  assert.equal(res.payload.allowEntries, false);
  assert.ok(res.payload.reasons.includes("ADVERSE_NEWS_BLACKOUT"));
  assert.ok(res.payload.reasons.includes("SOURCE_TIMESTAMP_STALE_OR_MISSING"));
});

test("XAUUSD requires a passing independent reference comparison", async () => {
  const res = response();
  await createHandler({ compareGold: () => ({ status: "BLOCK", deviationBps: 45 }) })(
    request({ instrument: "XAUUSD", bid: 2650, ask: 2650.5 }), res
  );
  assert.equal(res.payload.allowEntries, false);
  assert.ok(res.payload.reasons.includes("INDEPENDENT_GOLD_REFERENCE_DIVERGENCE"));
});

test("license binding, product family and DEMO scope are mandatory", async () => {
  for (const [overrides, body, expectedStatus] of [
    [{ license: { ...license, bound_mt5_login: "87654321" } }, {}, 403],
    [{ license: { ...license, product_code: "MT5_UNRELATED_PRODUCT" } }, {}, 403],
    [{}, { accountMode: "REAL" }, 400]
  ]) {
    const res = response();
    await createHandler(overrides)(request(body), res);
    assert.equal(res.statusCode, expectedStatus);
    assert.equal(res.payload.allowEntries, false);
  }
});

test("malformed XAUUSD quote is rejected before source evaluation", async () => {
  const res = response();
  await createHandler()(request({ instrument: "XAUUSD", bid: 0, ask: 0 }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.payload.allowEntries, false);
});

test("broker suffixes map to an audited canonical market without changing terminal symbol identity", async () => {
  let newsInstrument = null;
  const res = response();
  await createHandler({
    getNewsRisk: async ({ instrument }) => {
      newsInstrument = instrument;
      return { status: "CLEAR", provider: "NEWS", checkedAt: new Date(NOW).toISOString() };
    }
  })(request({ instrument: "EURUSD.a" }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.instrument, "EURUSD.A");
  assert.equal(res.payload.riskInstrument, "EURUSD");
  assert.equal(newsInstrument, "EURUSD");
});

test("standalone market gate accepts an unambiguous broker-prefixed symbol through the shared resolver", async () => {
  let newsInstrument = null;
  const res = response();
  await createHandler({
    getNewsRisk: async ({ instrument }) => {
      newsInstrument = instrument;
      return { status: "CLEAR", provider: "NEWS", checkedAt: new Date(NOW).toISOString() };
    }
  })(request({ instrument: "mEURUSD" }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.instrument, "MEURUSD");
  assert.equal(res.payload.riskInstrument, "EURUSD");
  assert.equal(newsInstrument, "EURUSD");
});

test("MT5 broker symbol prefixes and suffixes map only when the canonical instrument is unambiguous", () => {
  assert.equal(canonicalMt5RiskSymbol("mXAUUSD"), "XAUUSD");
  assert.equal(canonicalMt5RiskSymbol("EURUSD.a"), "EURUSD");
  assert.equal(canonicalMt5RiskSymbol("XAUUSDJPY"), null);
  assert.equal(canonicalMt5RiskSymbol("GOLD"), null);
});

test("invalid license expiry timestamps fail closed", async () => {
  const res = response();
  await createHandler({ license: { ...license, expires_at: "not-a-date" } })(request(), res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.payload.allowEntries, false);
});

test("standalone gate passes only when trusted independent adapters satisfy the complete shared standard", async () => {
  const asOf = new Date(NOW).toISOString();
  const evidence = [
    attestMarketEvidence({ category: "sentiment", direction: "BUY", source: "INDEPENDENT_SENTIMENT_A", confidence: 90, instrument: "EURUSD", asOf }),
    attestMarketEvidence({ category: "news", direction: "BUY", source: "INDEPENDENT_NEWS_B", confidence: 90, instrument: "EURUSD", asOf }),
    attestMarketEvidence({ category: "volatility", direction: "BUY", source: "INDEPENDENT_VOLATILITY_C", confidence: 90, instrument: "EURUSD", timeframe: "M5", asOf })
  ];
  const res = response();
  await createHandler({ env: { SCALPING_MAX_SPREAD_BPS: "10" }, getIndependentEvidence: async () => evidence })(request(), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.allowEntries, true);
  assert.equal(res.payload.decision, "ALLOW");
  assert.equal(res.payload.marketIntelligence.independentSources, 4);
  assert.equal(res.payload.marketIntelligence.direction, "BUY");
  assert.equal(res.payload.executionAuthorized, false);
});

test("shared market gate rejects independent evidence that conflicts with the terminal candidate", async () => {
  const asOf = new Date(NOW).toISOString();
  const evidence = [
    attestMarketEvidence({ category: "sentiment", direction: "SELL", source: "INDEPENDENT_SENTIMENT_A", confidence: 100, instrument: "EURUSD", asOf }),
    attestMarketEvidence({ category: "news", direction: "SELL", source: "INDEPENDENT_NEWS_B", confidence: 100, instrument: "EURUSD", asOf }),
    attestMarketEvidence({ category: "volatility", direction: "SELL", source: "INDEPENDENT_VOLATILITY_C", confidence: 100, instrument: "EURUSD", timeframe: "M5", asOf })
  ];
  const res = response();
  await createHandler({ env: { SCALPING_MAX_SPREAD_BPS: "10" }, getIndependentEvidence: async () => evidence })(request(), res);
  assert.equal(res.payload.allowEntries, false);
});

test("standalone market gate rejects missing or stale terminal quote-age evidence", async () => {
  for (const body of [{ quoteAgeMs: undefined }, { quoteAgeMs: 5001 }, { quoteAgeMs: -1 }]) {
    const res = response();
    await createHandler()(request(body), res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.payload.allowEntries, false);
  }
});
