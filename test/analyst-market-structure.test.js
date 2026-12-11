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

test("FVG output is explicit when absent or present", () => {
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

test("a completed wick-and-reclaim is reported as a sweep proxy", () => {
  const data = Array.from({ length: 60 }, (_, index) => {
    const high = 101 + Math.sin(index * 0.9) * 0.2;
    const low = 99 + Math.cos(index * 0.7) * 0.2;
    return { epoch: 1_800_000_000 + index * 900, open: 100, high, low, close: 100 };
  });
  data[35] = { epoch: 1_800_031_500, open: 100, high: 110, low: 99, close: 100.5 };
  data[59] = { epoch: 1_800_053_100, open: 100.2, high: 111, low: 99.8, close: 100.4 };
  const result = analyseMarketStructure(data);
  assert.equal(result.liquidity, "BUY_SIDE_SWEEP");
  assert.equal(result.executionAuthorized, false);
});

test("a completed close beyond the latest confirmed swing is labeled as a break", () => {
  const data = Array.from({ length: 60 }, (_, index) => {
    const high = 101 + Math.sin(index * 0.9) * 0.2;
    const low = 99 + Math.cos(index * 0.7) * 0.2;
    return { epoch: 1_800_000_000 + index * 900, open: 100, high, low, close: 100 };
  });
  data[35] = { epoch: 1_800_031_500, open: 100, high: 110, low: 99, close: 100.5 };
  data[59] = { epoch: 1_800_053_100, open: 111, high: 113, low: 110.5, close: 112.5 };
  const result = analyseMarketStructure(data);
  assert.equal(result.currentSwingBreak, "BULLISH BREAK");
});

test("an unmitigated three-candle bullish gap is bounded and reported active", () => {
  const data = Array.from({ length: 40 }, (_, index) => ({
    epoch: 1_800_000_000 + index * 900,
    open: 100, high: 101, low: 99, close: 100
  }));
  data[37] = { epoch: 1_800_033_300, open: 100, high: 102.5, low: 99, close: 100 };
  data[38] = { epoch: 1_800_034_200, open: 102.3, high: 103, low: 102, close: 102.5 };
  data[39] = { epoch: 1_800_035_100, open: 102.4, high: 103.2, low: 102.1, close: 102.8 };
  const result = analyseMarketStructure(data);
  assert.equal(result.fairValueGap.direction, "BULLISH");
  assert.equal(result.fairValueGap.status, "ACTIVE");
  assert.equal(result.fairValueGap.lower, 101);
  assert.equal(result.fairValueGap.upper, 102);
});
