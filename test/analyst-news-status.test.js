import test from "node:test";
import assert from "node:assert/strict";
import { combineAnalystNewsStatus } from "../lib/analyst-news-status.js";

test("news and calendar both clear is the only clear state", () => {
  assert.equal(combineAnalystNewsStatus({status:"CLEAR"},{status:"CLEAR"}), "CLEAR");
});

test("either verified blackout vetoes the combined status", () => {
  assert.equal(combineAnalystNewsStatus({status:"BLACKOUT"},{status:"CLEAR"}), "BLACKOUT");
  assert.equal(combineAnalystNewsStatus({status:"CLEAR"},{status:"BLACKOUT"}), "BLACKOUT");
  assert.equal(combineAnalystNewsStatus({status:"UNKNOWN"},{status:"BLACKOUT"}), "BLACKOUT");
});

test("missing, unknown, invalid or partial feeds never become clear", () => {
  assert.equal(combineAnalystNewsStatus({status:"CLEAR"},{status:"UNKNOWN"}), "UNKNOWN");
  assert.equal(combineAnalystNewsStatus({status:"CLEAR"},null), "UNKNOWN");
  assert.equal(combineAnalystNewsStatus(null,{status:"CLEAR"}), "UNKNOWN");
  assert.equal(combineAnalystNewsStatus({status:"NO_DATA"},{status:"CLEAR"}), "UNKNOWN");
  assert.equal(combineAnalystNewsStatus(null,null), "UNKNOWN");
});
