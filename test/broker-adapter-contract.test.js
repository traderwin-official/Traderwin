import test from "node:test";
import assert from "node:assert/strict";
import { createBrokerAdapterRegistry, isBrokerCode, validateBrokerPortfolioSnapshot } from "../lib/broker-adapter-contract.js";

const scope = { userId: "u1", accountMode: "DEMO", broker: "MT5", accountRef: "a1" };
const snapshot = {
  userId: "u1", accountMode: "DEMO", broker: "MT5", accountRef: "a1",
  source: "verified-mt5",
  asOf: new Date(1_000_000).toISOString(),
  maxAgeMs: 5000,
  positions: [{
    id: "ticket-1", userId: "u1", accountMode: "DEMO", broker: "MT5",
    accountRef: "a1", source: "BOT", status: "OPEN", profitUsd: 21,
    profitCurrency: "USD"
  }]
};

test("accepts a fresh position only when account identity and USD valuation match", () => {
  assert.equal(validateBrokerPortfolioSnapshot(snapshot, scope, 1_001_000).ok, true);
  assert.equal(validateBrokerPortfolioSnapshot(snapshot, scope, 1_006_000).reason, "STALE_MARKET_DATA");
  const wrongCurrency = structuredClone(snapshot);
  wrongCurrency.positions[0].profitCurrency = "EUR";
  assert.equal(validateBrokerPortfolioSnapshot(wrongCurrency, scope, 1_001_000).reason, "UNVERIFIED_POSITION_OR_USD_VALUATION");
});

test("accepts normalized broker codes without claiming the brand is connected", () => {
  assert.equal(isBrokerCode("EXNESS_MT5"), true);
  assert.equal(isBrokerCode("FXPRO_MT4"), true);
  assert.equal(isBrokerCode("JUSTMARKETS_MT5"), true);
  assert.equal(isBrokerCode("FxPro"), false);
  assert.equal(isBrokerCode("BROKER/ANYTHING"), false);
  const exness = { broker: "EXNESS_MT5", loadSnapshot() {}, closePosition() {} };
  const registry = createBrokerAdapterRegistry({ EXNESS_MT5: exness });
  assert.equal(registry.supports("EXNESS_MT5"), true);
  assert.equal(registry.supports("DERIV"), false);
  assert.deepEqual(registry.list(), ["EXNESS_MT5"]);
  assert.deepEqual(registry.getCapabilities("EXNESS_MT5"), {
    readDemo: true, readReal: false, closeDemo: false, closeReal: false, openReal: false
  });
  assert.equal(registry.getCapabilities("MISSING"), null);
});

test("registry requires complete, correctly named adapters", () => {
  assert.throws(() => createBrokerAdapterRegistry({ MT5: { broker: "DERIV" } }), TypeError);
  assert.throws(() => createBrokerAdapterRegistry({ "FxPro MT5": { broker: "FxPro MT5" } }), TypeError);
  assert.throws(() => createBrokerAdapterRegistry(null), TypeError);
});

test("portfolio validation rejects malformed broker identifiers", () => {
  const invalidScope = { ...scope, broker: "Exness" };
  assert.equal(validateBrokerPortfolioSnapshot(snapshot, invalidScope, 1_001_000).reason, "INVALID_ACCOUNT_SCOPE");
});


test("requires top-level identity even when a portfolio has no open positions", () => {
  const empty = { ...snapshot, positions: [] };
  assert.equal(validateBrokerPortfolioSnapshot(empty, scope, 1_001_000).ok, true);
  assert.equal(validateBrokerPortfolioSnapshot({ ...empty, userId: "other-user" }, scope, 1_001_000).reason, "INVALID_MARKET_SNAPSHOT");
  assert.equal(validateBrokerPortfolioSnapshot({ ...empty, accountRef: "other-account" }, scope, 1_001_000).reason, "INVALID_MARKET_SNAPSHOT");
});
