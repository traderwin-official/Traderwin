import test from "node:test";
import assert from "node:assert/strict";
import { planMt5DemoPositionProtection } from "../lib/mt5-demo-position-protection.js";

const accountRef = "12345678-1234-4234-8234-123456789012";
const nowMs = 1_800_000_000_000;
const quotesBySymbol = {
  XAUUSD: {
    bid: 101,
    ask: 101.02,
    timestampMs: nowMs,
    tickSize: 0.01,
    point: 0.01,
    stopsLevelPoints: 0,
    freezeLevelPoints: 0
  }
};
const botBuy = {
  ticket: "1001", accountRef, accountMode: "DEMO", magic: 62026001,
  symbol: "XAUUSD", direction: "BUY", entryPrice: 100,
  stopLoss: 0, takeProfit: 110
};

test("plans a separate 70% protection decision for every bot-owned DEMO position", () => {
  const result = planMt5DemoPositionProtection({
    accountRef, accountMode: "DEMO", botMagicNumber: 62026001,
    positions: [botBuy, { ...botBuy, ticket: "1002", direction: "SELL", entryPrice: 102, takeProfit: 90 }],
    quotesBySymbol, nowMs
  });
  assert.equal(result.decisions.length, 2);
  assert.equal(result.decisions[0].status, "MODIFY_REQUIRED");
  assert.equal(result.decisions[0].proposedStopLoss, 100.7);
  assert.equal(result.decisions[1].status, "MODIFY_REQUIRED");
  assert.equal(result.decisions[1].proposedStopLoss, 101.32);
  assert.equal(result.modifyRequired, 2);
});

test("never plans changes for manual positions", () => {
  const result = planMt5DemoPositionProtection({
    accountRef, accountMode: "DEMO", botMagicNumber: 62026001,
    positions: [{ ...botBuy, magic: 0 }], quotesBySymbol, nowMs
  });
  assert.equal(result.decisions[0].status, "MANUAL_POSITION_SKIPPED");
  assert.equal(result.modifyRequired, 0);
});

test("blocks cross-account and non-DEMO position snapshots", () => {
  const result = planMt5DemoPositionProtection({
    accountRef, accountMode: "DEMO", botMagicNumber: 62026001,
    positions: [{ ...botBuy, accountRef: "another-account" }, { ...botBuy, ticket: "1002", accountMode: "REAL" }],
    quotesBySymbol, nowMs
  });
  assert.deepEqual(result.decisions.map(item => item.status), ["IDENTITY_MISMATCH", "IDENTITY_MISMATCH"]);
});

test("fails closed on stale or future quotes independently per symbol", () => {
  const result = planMt5DemoPositionProtection({
    accountRef, accountMode: "DEMO", botMagicNumber: 62026001,
    positions: [botBuy, { ...botBuy, ticket: "1002", symbol: "EURUSD" }],
    quotesBySymbol: {
      XAUUSD: { ...quotesBySymbol.XAUUSD, timestampMs: nowMs - 3001 },
      EURUSD: { ...quotesBySymbol.XAUUSD, timestampMs: nowMs + 1 }
    },
    nowMs
  });
  assert.deepEqual(result.decisions.map(item => item.status), [
    "STALE_OR_MISSING_QUOTE", "STALE_OR_MISSING_QUOTE"
  ]);
});

test("protects all already-open positions rather than truncating at the 15-entry cap", () => {
  const positions = Array.from({ length: 18 }, (_, index) => ({
    ...botBuy, ticket: String(2000 + index), entryPrice: 100,
    takeProfit: 110
  }));
  const result = planMt5DemoPositionProtection({
    accountRef, accountMode: "DEMO", botMagicNumber: 62026001,
    positions, quotesBySymbol, nowMs
  });
  assert.equal(result.decisions.length, 18);
  assert.equal(result.modifyRequired, 18);
});

test("requires a verified DEMO account and positive bot magic number", () => {
  assert.throws(() => planMt5DemoPositionProtection({
    accountRef, accountMode: "REAL", botMagicNumber: 62026001,
    positions: [], quotesBySymbol, nowMs
  }), TypeError);
  assert.throws(() => planMt5DemoPositionProtection({
    accountRef, accountMode: "DEMO", botMagicNumber: 0,
    positions: [], quotesBySymbol, nowMs
  }), TypeError);
});


test("fails closed for missing, malformed and duplicated broker position tickets", () => {
  const result = planMt5DemoPositionProtection({
    accountRef, accountMode: "DEMO", botMagicNumber: 62026001,
    positions: [
      { ...botBuy, ticket: "" },
      { ...botBuy, ticket: "0" },
      { ...botBuy, ticket: "not-a-ticket" },
      { ...botBuy, ticket: "9001" },
      { ...botBuy, ticket: "9001" }
    ],
    quotesBySymbol, nowMs
  });
  assert.deepEqual(result.decisions.map(item => item.status), [
    "POSITION_ID_INVALID",
    "POSITION_ID_INVALID",
    "POSITION_ID_INVALID",
    "DUPLICATE_POSITION_TICKET",
    "DUPLICATE_POSITION_TICKET"
  ]);
  assert.equal(result.modifyRequired, 0);
});

test("protection planning is read-only and preserves original position fields", () => {
  const position = Object.freeze({ ...botBuy });
  const positions = Object.freeze([position]);
  const quote = Object.freeze({ ...quotesBySymbol.XAUUSD });
  const result = planMt5DemoPositionProtection({
    accountRef, accountMode: "DEMO", botMagicNumber: 62026001,
    positions, quotesBySymbol: Object.freeze({ XAUUSD: quote }), nowMs
  });
  assert.equal(result.decisions[0].status, "MODIFY_REQUIRED");
  assert.equal(position.stopLoss, 0);
  assert.equal(position.takeProfit, 110);
  assert.equal(position.entryPrice, 100);
  assert.equal(result.decisions[0].takeProfit, 110);
});
