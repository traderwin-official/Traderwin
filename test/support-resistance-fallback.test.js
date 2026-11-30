import test from "node:test";
import assert from "node:assert/strict";
import { calculateSupportResistance } from "../lib/strategy-engine.js";

test("support and resistance fall back to labelled recent range extremes when no pivots exist", () => {
  const candles = Array.from({length:35}, (_,i) => {
    const base = 100 + i * 0.5;
    return {open:base+0.05,high:base+0.2,low:base-0.1,close:base+0.1};
  });
  const result = calculateSupportResistance(candles);
  assert.equal(result.support.price, candles.slice(-30).reduce((v,c)=>Math.min(v,c.low),Infinity));
  assert.equal(result.resistance.price, candles.slice(-30).reduce((v,c)=>Math.max(v,c.high),-Infinity));
  assert.equal(result.support.source, "RECENT_RANGE_EXTREME");
  assert.equal(result.resistance.source, "RECENT_RANGE_EXTREME");
  assert.equal(result.support.strength, "developing");
  assert.equal(result.resistance.strength, "developing");
});
