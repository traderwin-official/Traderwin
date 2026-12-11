import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../mt5/Experts/YoungTigerBridge.mq5", import.meta.url), "utf8");

test("MT5 candle history ordering compares UTC-normalized epochs, not broker-local timestamps", () => {
  assert.match(source,
    /long epoch=\(long\)rates\[i\]\.time-\(long\)brokerUtcOffsetSeconds;/);
  assert.match(source,
    /\(i>0 && \(\(long\)rates\[i-1\]\.time-\(long\)brokerUtcOffsetSeconds\)>=epoch\)/);
  assert.doesNotMatch(source, /\(i>0 && \(long\)rates\[i-1\]\.time>=epoch\)/);
});

test("MT5 bridge candle snapshots use completed bars and require full requested history", () => {
  assert.match(source, /CopyRates\(symbol,timeframe,1,count,rates\)/);
  assert.match(source, /if\(copied!=count\)/);
  assert.match(source, /m1Candles=BuildCandleSnapshots\(symbol,PERIOD_M1,180\)/);
  assert.match(source, /m5Candles=BuildCandleSnapshots\(symbol,PERIOD_M5,120\)/);
  assert.match(source, /m15Candles=BuildCandleSnapshots\(symbol,PERIOD_M15,60\)/);
  assert.match(source, /h1Candles=BuildCandleSnapshots\(symbol,PERIOD_H1,40\)/);
  assert.match(source, /h4Candles=BuildCandleSnapshots\(symbol,PERIOD_H4,30\)/);
});
