import test from "node:test";
import assert from "node:assert/strict";
import { analyseTigerFibonacciPsychology } from "../lib/strategy-engine.js";

function continuationCandles(direction) {
  const candles = [];
  for (let i = 0; i < 60; i++) {
    const close = direction === "BUY" ? 100 + i * 0.2 : 200 - i * 0.2;
    candles.push({
      open: close - (direction === "BUY" ? 0.04 : -0.04),
      high: close + 0.08,
      low: close - 0.08,
      close
    });
  }

  const base = candles.slice(44, 54);
  if (direction === "BUY") {
    const reclaim = candles[56].close;
    candles[56] = { open: reclaim + 0.04, high: reclaim + 0.08, low: Math.min(...base.map(x => x.low)) - 1, close: reclaim };
    candles[59] = { open: 111.2, high: 112.0, low: 111.1, close: 111.9 };
  } else {
    const reclaim = candles[56].close;
    candles[56] = { open: reclaim - 0.04, high: Math.max(...base.map(x => x.high)) + 1, low: reclaim - 0.08, close: reclaim };
    candles[59] = { open: 188.8, high: 188.9, low: 188.0, close: 188.1 };
  }
  return candles;
}

test("Tiger accepts a decisive bullish continuation after a reclaimed liquidity sweep without requiring consolidation", () => {
  const candles = continuationCandles("BUY");
  const result = analyseTigerFibonacciPsychology(candles, { trendCandles: candles, trendTimeframe: "M15" });
  assert.equal(result.direction, "BUY");
  assert.equal(result.indicators.entryPattern, "SWEEP_CONTINUATION");
  assert.equal(result.indicators.liquiditySweep, "BULLISH");
  assert.equal(result.confidence, 82);
});

test("Tiger accepts a decisive bearish continuation after a reclaimed liquidity sweep without requiring consolidation", () => {
  const candles = continuationCandles("SELL");
  const result = analyseTigerFibonacciPsychology(candles, { trendCandles: candles, trendTimeframe: "M15" });
  assert.equal(result.direction, "SELL");
  assert.equal(result.indicators.entryPattern, "SWEEP_CONTINUATION");
  assert.equal(result.indicators.liquiditySweep, "BEARISH");
  assert.equal(result.confidence, 82);
});
