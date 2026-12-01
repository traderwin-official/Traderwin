import test from "node:test";
import assert from "node:assert/strict";
import { validateAccountPreferences } from "../lib/account-preferences.js";

test("DEMO accepts its displayed low-risk range", () => {
  assert.deepEqual(validateAccountPreferences({
    accountMode: "DEMO", maxRiskPerTradePct: 0.01, maxDailyLossPct: 0.1
  }), { ok: true, mode: "DEMO", risk: 0.01, daily: 0.1 });
});

test("DEMO rejects values above the paper-profile hard limits", () => {
  assert.equal(validateAccountPreferences({
    accountMode: "DEMO", maxRiskPerTradePct: 0.26, maxDailyLossPct: 0.5
  }).ok, false);
  assert.equal(validateAccountPreferences({
    accountMode: "DEMO", maxRiskPerTradePct: 0.1, maxDailyLossPct: 1.01
  }).ok, false);
});

test("REAL requires its own acknowledgement and separate risk range", () => {
  assert.equal(validateAccountPreferences({
    accountMode: "REAL", maxRiskPerTradePct: 0.1, maxDailyLossPct: 0.5
  }).error, "REAL risk acknowledgement is required.");
  assert.deepEqual(validateAccountPreferences({
    accountMode: "REAL", maxRiskPerTradePct: 2, maxDailyLossPct: 10,
    acknowledgeRealRisk: true
  }), { ok: true, mode: "REAL", risk: 2, daily: 10 });
});

test("REAL rejects values outside its configured preference range", () => {
  assert.equal(validateAccountPreferences({
    accountMode: "REAL", maxRiskPerTradePct: 2.01, maxDailyLossPct: 5,
    acknowledgeRealRisk: true
  }).ok, false);
});
