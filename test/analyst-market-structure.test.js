import test from "node:test";
import assert from "node:assert/strict";
import { analyseMarketStructure } from "../lib/analyst-market-structure.js";

function candles(count = 60) {
  return Array.from({ length: count }, (_, index) => {
    const base = 2000 + index * 0.8 + Math.sin(index * 1.7) * 2;
    return {
      epoch: 1_800_000_000 + index * 900,
      open: base - 0.4,
      high: base + 1.2,
      low: base - 1.2,
      close: base + 0.4
    };
  });
}

test("market structure rejects insufficient and malformed candle history", () => {
  assert.throws(() => analyseMarketStructure(candles(20)), /completed candles/);
  const malformed = candles();
  malformed[10] = { open: 10, high: 8, low: 9, close: 10 };
  assert.throws(() => analyseMarketStructure(malformed), /Invalid OHLC/);
});

test("market structure returns descriptive BOS/CHOCH context without execution authority", () => {
  const result = analyseMarketStructure(candles());
  assert.equal(result.methodology, "CONFIRMED_PIVOT_OHLC_V1");
  assert.equal(result.candleCount, 60);
  assert.ok(["BULLISH", "BEARISH", "RANGING / MIXED", "UNCONFIRMED"].includes(result.structuralDirection));
  assert.ok(typeof result.lastHistoricalEvent === "string");
  assert.ok(["INTACT", "BROKEN", "NOT_ESTABLISHED"].includes(result.protectedLevelStatus));
  assert.equal(result.executionAuthorized, false);
  assert.ok(Array.isArray(result.limitations) && result.limitations.length >= 3);
});

test("fair value gap output is explicit when no gap is found or one is active", () => {
  const result = analyseMarketStructure(candles());
  assert.ok(["NOT_FOUND", "ACTIVE", "MITIGATED"].includes(result.fairValueGap.status));
  if (result.fairValueGap.status === "NOT_FOUND") {
    assert.equal(result.fairValueGap.direction, "NONE");
    assert.equal(result.fairValueGap.lower, null);
    assert.equal(result.fairValueGap.upper, null);
  } else {
    assert.ok(result.fairValueGap.lower < result.fairValueGap.upper);
  }
});
