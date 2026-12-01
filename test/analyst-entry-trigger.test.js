import test from "node:test";
import assert from "node:assert/strict";
import { assessAnalystEntryTrigger } from "../lib/analyst-entry-trigger.js";

test("confirms only a directional completed-candle breakout", () => {
  assert.equal(assessAnalystEntryTrigger({direction:"BUY",indicators:{breakout:1}}).confirmed,true);
  assert.equal(assessAnalystEntryTrigger({direction:"SELL",indicators:{breakout:-1}}).confirmed,true);
  assert.equal(assessAnalystEntryTrigger({direction:"BUY",indicators:{breakout:-1}}).confirmed,false);
});

test("confirms matching liquidity sweep plus structure continuation", () => {
  const result=assessAnalystEntryTrigger({direction:"SELL",indicators:{
    liquiditySweep:"BEARISH",structureConfirmation:"BEARISH_BREAK",rejection:"NONE"
  }});
  assert.equal(result.confirmed,true);
  assert.equal(result.type,"LIQUIDITY_SWEEP_CONTINUATION");
});

test("does not mistake directional bias or timeframe agreement for an entry trigger", () => {
  const result=assessAnalystEntryTrigger({direction:"BUY",indicators:{
    ema9:2300,ema21:2290,rsi14:61,breakout:0,liquiditySweep:"NONE",
    structureConfirmation:"NONE",rejection:"NONE"
  }});
  assert.equal(result.confirmed,false);
  assert.equal(result.type,"NONE");
  assert.match(result.reason,/no matching completed-candle breakout/i);
});

test("does not confirm a structure break against the candidate direction", () => {
  const result=assessAnalystEntryTrigger({direction:"BUY",indicators:{
    structureConfirmation:"BEARISH_BREAK",liquiditySweep:"BULLISH"
  }});
  assert.equal(result.confirmed,false);
});
