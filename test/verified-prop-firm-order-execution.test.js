import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { preflightVerifiedPropFirmOrder } from "../lib/verified-prop-firm-order-preflight.js";

test("verified prop-firm preflight is a policy check, not a broker order executor", async () => {
  const source = await readFile(new URL("../lib/verified-prop-firm-order-preflight.js", import.meta.url), "utf8");
  assert.match(source, /preflightPropFirmOrder/);
  assert.doesNotMatch(source, /placeRealOrder|submitOrder|sendOrder|fetch\(.*\/orders/);
});

test("a verified profile can only produce a preflight result and cannot dispatch a REAL order", async () => {
  const db = { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) }) }) }) }) }) };
  const result = await preflightVerifiedPropFirmOrder({
    db, brokerRegistry: { get: () => null },
    scope: { userId: "user-1", broker: "EXNESS_MT5", accountRef: "acct-1", accountMode: "REAL", firmName: "Example", programName: "Challenge", accountStage: "FUNDED" },
    candidate: { symbol: "XAUUSD", side: "BUY", volume: 0.01, stopLoss: 2000, takeProfit: 2010 },
    now: Date.now()
  });
  assert.equal(result.allowed, false);
  assert.ok(result.reasons.length > 0);
});
