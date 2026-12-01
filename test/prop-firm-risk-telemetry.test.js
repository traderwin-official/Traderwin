import test from "node:test";
import assert from "node:assert/strict";
import { validatePropFirmRiskTelemetry } from "../lib/prop-firm-risk-telemetry.js";

const now = Date.now();
const scope = {
  userId: "11111111-1111-4111-8111-111111111111",
  broker: "EXNESS_MT5",
  accountRef: "funded-account-1",
  accountMode: "DEMO"
};
const telemetry = {
  verified: true,
  ...scope,
  dailyDrawdownPct: 1.2,
  overallDrawdownPct: 2.4,
  openRiskPct: 0.8,
  openPositions: 2,
  asOf: new Date(now - 1000).toISOString(),
  maxAgeMs: 5000
};

test("accepts fresh risk telemetry only for the exact account scope", () => {
  const result = validatePropFirmRiskTelemetry(telemetry, scope, now);
  assert.equal(result.ok, true);
  assert.equal(result.telemetry.accountRef, scope.accountRef);
  assert.equal(result.telemetry.openRiskPct, 0.8);
});

test("rejects cross-user, cross-broker, cross-account and cross-mode telemetry", () => {
  for (const patch of [
    { userId: "22222222-2222-4222-8222-222222222222" },
    { broker: "OTHER_MT5" },
    { accountRef: "other-account" },
    { accountMode: "REAL" }
  ]) {
    assert.equal(validatePropFirmRiskTelemetry({ ...telemetry, ...patch }, scope, now).ok, false);
  }
});

test("rejects missing verification, invalid drawdown and invalid risk counts", () => {
  for (const patch of [
    { verified: false },
    { dailyDrawdownPct: -0.1 },
    { overallDrawdownPct: 101 },
    { openRiskPct: Number.NaN },
    { openPositions: 1.5 },
    { maxAgeMs: 60_001 },
    { asOf: "not-a-date" }
  ]) {
    assert.equal(validatePropFirmRiskTelemetry({ ...telemetry, ...patch }, scope, now).ok, false);
  }
});

test("rejects stale and future-dated bridge risk telemetry", () => {
  assert.equal(validatePropFirmRiskTelemetry({
    ...telemetry, asOf: new Date(now - 6000).toISOString()
  }, scope, now).reason, "STALE_PROP_FIRM_RISK_TELEMETRY");
  assert.equal(validatePropFirmRiskTelemetry({
    ...telemetry, asOf: new Date(now + 1).toISOString()
  }, scope, now).reason, "STALE_PROP_FIRM_RISK_TELEMETRY");
});
