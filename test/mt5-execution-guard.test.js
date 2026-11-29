import test from "node:test";
import assert from "node:assert/strict";
import {
  validateMt5SymbolSpec,
  normalizeMt5VolumeDown,
  validateMt5ExecutableQuote,
  buildMt5MarketOrderIntent,
  calculateMt5RiskSizedVolume,
  buildMt5RiskSizedMarketOrderIntent
} from "../lib/mt5-execution-guard.js";

const nowMs = 1_000_000;
const spec = {
  symbol: "XAUUSD.a",
  digits: 2,
  point: 0.01,
  tradeTickSize: 0.01,
  tradeTickValue: 1,
  contractSize: 100,
  volumeMin: 0.01,
  volumeMax: 50,
  volumeStep: 0.01,
  stopsLevelPoints: 20,
  freezeLevelPoints: 10,
  tradeMode: "FULL",
  currencyBase: "XAU",
  currencyProfit: "USD",
  currencyMargin: "USD"
};
const quote = {
  symbol: "XAUUSD.a",
  bid: 2350.00,
  ask: 2350.20,
  asOf: new Date(nowMs).toISOString(),
  tradeAllowed: true
};

test("validates exact broker symbol specifications and rejects mismatches", () => {
  assert.equal(validateMt5SymbolSpec(spec, "XAUUSD.a").symbol, "XAUUSD.a");
  assert.throws(() => validateMt5SymbolSpec(spec, "XAUUSD"), /different broker symbol/);
  assert.throws(() => validateMt5SymbolSpec({ ...spec, volumeStep: 0 }, spec.symbol), /incomplete/);
  assert.throws(() => validateMt5SymbolSpec({ ...spec, tradeMode: "UNKNOWN" }, spec.symbol), /incomplete/);
  assert.throws(() => validateMt5SymbolSpec({ ...spec, tradeTickSize: 0.003 }, spec.symbol), /inconsistent/);
});

test("rounds requested volume down to broker step without increasing exposure", () => {
  assert.equal(normalizeMt5VolumeDown(0.037, spec), 0.03);
  assert.equal(normalizeMt5VolumeDown(0.01, spec), 0.01);
  assert.throws(() => normalizeMt5VolumeDown(0.009, spec), /below the broker minimum/);
  assert.throws(() => normalizeMt5VolumeDown(50.01, spec), /exceeds the broker maximum/);
});

test("requires fresh, exact-symbol, tradeable bid and ask quotes", () => {
  const valid = validateMt5ExecutableQuote(quote, {
    symbol: spec.symbol, maxAgeMs: 1500, now: () => nowMs
  });
  assert.ok(Math.abs(valid.spread - 0.2) < 1e-9);
  assert.throws(() => validateMt5ExecutableQuote({ ...quote, symbol: "XAUUSD" }, {
    symbol: spec.symbol, now: () => nowMs
  }), /unavailable, stale/);
  assert.throws(() => validateMt5ExecutableQuote({ ...quote, asOf: new Date(nowMs - 1501).toISOString() }, {
    symbol: spec.symbol, now: () => nowMs
  }), /unavailable, stale/);
  assert.throws(() => validateMt5ExecutableQuote({ ...quote, asOf: new Date(nowMs + 1).toISOString() }, {
    symbol: spec.symbol, now: () => nowMs
  }), /unavailable, stale/);
  assert.throws(() => validateMt5ExecutableQuote({ ...quote, tradeAllowed: false }, {
    symbol: spec.symbol, now: () => nowMs
  }), /unavailable, stale/);
});

test("builds a BUY intent using broker ask, rounded volume and full-position protection", () => {
  const intent = buildMt5MarketOrderIntent({
    side: "BUY",
    requestedVolume: 0.037,
    stopLoss: 2349.50,
    takeProfit: 2351.00,
    symbolSpec: spec,
    quote,
    maxSpreadPoints: 25,
    now: () => nowMs
  });
  assert.equal(intent.symbol, "XAUUSD.a");
  assert.equal(intent.requestedPrice, quote.ask);
  assert.equal(intent.volume, 0.03);
  assert.equal(intent.executionAuthorized, false);
  assert.equal(intent.requiresBrokerRevalidation, true);
});

test("builds a SELL intent using broker bid and checks protective stop direction", () => {
  const intent = buildMt5MarketOrderIntent({
    side: "SELL",
    requestedVolume: 0.1,
    stopLoss: 2350.70,
    takeProfit: 2349.50,
    symbolSpec: spec,
    quote,
    maxSpreadPoints: 25,
    now: () => nowMs
  });
  assert.equal(intent.requestedPrice, quote.bid);
  assert.equal(intent.side, "SELL");
  assert.throws(() => buildMt5MarketOrderIntent({
    side: "SELL",
    requestedVolume: 0.1,
    stopLoss: 2349.50,
    takeProfit: 2351.00,
    symbolSpec: spec,
    quote,
    maxSpreadPoints: 25,
    now: () => nowMs
  }), /SELL protective stops/);
});

test("blocks wide spreads, invalid stop distances and unsupported trade modes", () => {
  assert.throws(() => buildMt5MarketOrderIntent({
    side: "BUY", requestedVolume: 0.1, stopLoss: 2349.5, takeProfit: 2351,
    symbolSpec: spec, quote, maxSpreadPoints: 10, now: () => nowMs
  }), /spread exceeds/);
  assert.throws(() => buildMt5MarketOrderIntent({
    side: "BUY", requestedVolume: 0.1, stopLoss: 2349.9, takeProfit: 2351,
    symbolSpec: spec, quote, maxSpreadPoints: 25, now: () => nowMs
  }), /minimum stop-distance/);
  assert.throws(() => buildMt5MarketOrderIntent({
    side: "SELL", requestedVolume: 0.1, stopLoss: 2350.7, takeProfit: 2349.5,
    symbolSpec: { ...spec, tradeMode: "LONG_ONLY" }, quote,
    maxSpreadPoints: 25, now: () => nowMs
  }), /does not permit this entry direction/);
  assert.throws(() => buildMt5MarketOrderIntent({
    side: "BUY", requestedVolume: 0.1, stopLoss: 2349.5, takeProfit: 2351,
    symbolSpec: { ...spec, tradeMode: "CLOSE_ONLY" }, quote,
    maxSpreadPoints: 25, now: () => nowMs
  }), /does not permit this entry direction/);
});

test("rejects invalid sides, non-tick-aligned stops and missing spread policy", () => {
  assert.throws(() => buildMt5MarketOrderIntent({
    side: "HOLD", requestedVolume: 0.1, stopLoss: 2349.5, takeProfit: 2351,
    symbolSpec: spec, quote, maxSpreadPoints: 25, now: () => nowMs
  }), /side must be BUY or SELL/);
  assert.throws(() => buildMt5MarketOrderIntent({
    side: "BUY", requestedVolume: 0.1, stopLoss: 2349.505, takeProfit: 2351,
    symbolSpec: spec, quote, maxSpreadPoints: 25, now: () => nowMs
  }), /tick-aligned/);
  assert.throws(() => buildMt5MarketOrderIntent({
    side: "BUY", requestedVolume: 0.1, stopLoss: 2349.5, takeProfit: 2351,
    symbolSpec: spec, quote, maxSpreadPoints: -1, now: () => nowMs
  }), /maximum spread/);
});


test("sizes MT5 volume from broker tick value while keeping buffered risk below USD budget", () => {
  const risk = calculateMt5RiskSizedVolume({
    riskBudgetAccountCurrency: 10,
    accountCurrency: "USD",
    symbolSpec: spec,
    entryPrice: quote.ask,
    stopLoss: 2349.50,
    riskBufferPct: 10
  });
  assert.equal(risk.volume, 0.12);
  assert.ok(risk.estimatedLossAccountCurrency <= 10);
  assert.ok(risk.bufferedLossAccountCurrency <= 10);
  assert.ok(Math.abs(risk.stopDistanceTicks - 70) < 1e-8);
});

test("blocks MT5 risk sizing when account currency or stop inputs are unverified", () => {
  assert.throws(() => calculateMt5RiskSizedVolume({
    riskBudgetAccountCurrency: 10, accountCurrency: "KES",
    symbolSpec: spec, entryPrice: quote.ask, stopLoss: 2349.5
  }), /requires a USD account/);
  assert.throws(() => calculateMt5RiskSizedVolume({
    riskBudgetAccountCurrency: 0, accountCurrency: "USD",
    symbolSpec: spec, entryPrice: quote.ask, stopLoss: 2349.5
  }), /risk budget/);
  assert.throws(() => calculateMt5RiskSizedVolume({
    riskBudgetAccountCurrency: 0.5, accountCurrency: "USD",
    symbolSpec: spec, entryPrice: quote.ask, stopLoss: 2349.5
  }), /below the broker minimum/);
  assert.throws(() => calculateMt5RiskSizedVolume({
    riskBudgetAccountCurrency: 10, accountCurrency: "USD",
    symbolSpec: spec, entryPrice: quote.ask, stopLoss: 2349.505
  }), /tick-aligned/);
});

test("builds a non-executable risk-sized MT5 market intent with one full-position stop and target", () => {
  const intent = buildMt5RiskSizedMarketOrderIntent({
    side: "BUY",
    riskBudgetAccountCurrency: 10,
    accountCurrency: "USD",
    stopLoss: 2349.5,
    takeProfit: 2351,
    symbolSpec: spec,
    quote,
    riskBufferPct: 10,
    maxSpreadPoints: 25,
    now: () => nowMs
  });
  assert.equal(intent.volume, 0.12);
  assert.equal(intent.requestedPrice, quote.ask);
  assert.ok(intent.bufferedLossAccountCurrency <= intent.riskBudgetAccountCurrency);
  assert.equal(intent.executionAuthorized, false);
  assert.equal(intent.requiresBrokerRevalidation, true);
});
