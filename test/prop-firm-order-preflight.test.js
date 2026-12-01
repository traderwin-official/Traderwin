import test from "node:test";
import assert from "node:assert/strict";
import { preflightPropFirmOrder } from "../lib/prop-firm-order-preflight.js";

const now = Date.now();
const scope = {
  userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  broker: "EXAMPLE_MT5",
  accountRef: "funded-123",
  accountMode: "DEMO",
  firmName: "Example Funding"
};
const policy = {
  firmName: "Example Funding", accountMode: "DEMO",
  maxDailyLossPct: 5, maxOverallLossPct: 10,
  maxRiskPerTradePct: 1, maxTotalOpenRiskPct: 3,
  dailyLossBasis: "START_OF_DAY_EQUITY",
  overallLossBasis: "INITIAL_BALANCE",
  maxOpenPositions: 4, allowEAs: true,
  allowScalping: false, allowNewsTrading: false,
  allowWeekendHolding: true, policyVersion: "terms-2026-11"
};
const candidate = {
  riskPct: 0.5, strategy: "STANDARD", usesEA: false,
  duringRestrictedNews: false, holdsOverWeekend: false
};
const snapshot = {
  connected: true, userId: scope.userId, broker: scope.broker, accountRef: scope.accountRef,
  accountMode: scope.accountMode,
  propFirmRisk: {
    verified: true, userId: scope.userId, broker: scope.broker, accountRef: scope.accountRef,
    accountMode: scope.accountMode, dailyDrawdownPct: 1,
    overallDrawdownPct: 2, openRiskPct: 0.5, openPositions: 1,
    asOf: new Date(now - 1000).toISOString(), maxAgeMs: 30_000
  }
};
const registryFor = adapter => ({ get: code => code === scope.broker ? adapter : null });

test("uses an authenticated broker adapter snapshot before evaluating a prop-firm trade", async () => {
  let receivedScope;
  const result = await preflightPropFirmOrder({
    brokerRegistry: registryFor({ loadSnapshot: async value => { receivedScope = value; return snapshot; } }),
    scope, policy, candidate, now
  });
  assert.equal(result.allowed, true);
  assert.equal(receivedScope.userId, scope.userId);
  assert.equal(receivedScope.accountRef, scope.accountRef);
});

test("fails closed when adapter is missing or snapshot cannot be loaded", async () => {
  assert.deepEqual((await preflightPropFirmOrder({ brokerRegistry: { get: () => null }, scope, policy, candidate, now })).reasons, ["BROKER_ADAPTER_NOT_CONFIGURED"]);
  assert.deepEqual((await preflightPropFirmOrder({ brokerRegistry: registryFor({ loadSnapshot: async () => { throw new Error("offline"); } }), scope, policy, candidate, now })).reasons, ["BROKER_ACCOUNT_SNAPSHOT_UNAVAILABLE"]);
});

test("rejects mismatched firm/account and unverified bridge risk metrics", async () => {
  assert.deepEqual((await preflightPropFirmOrder({ brokerRegistry: registryFor({ loadSnapshot: async () => snapshot }), scope: { ...scope, firmName: "Other Firm" }, policy, candidate, now })).reasons, ["PROP_FIRM_POLICY_ACCOUNT_MISMATCH"]);
  const invalid = { ...snapshot, propFirmRisk: { ...snapshot.propFirmRisk, accountRef: "someone-elses-account" } };
  assert.deepEqual((await preflightPropFirmOrder({ brokerRegistry: registryFor({ loadSnapshot: async () => invalid }), scope, policy, candidate, now })).reasons, ["UNVERIFIED_PROP_FIRM_RISK_SNAPSHOT"]);
});

test("blocks stale risk snapshots and disallowed strategies", async () => {
  const stale = { ...snapshot, propFirmRisk: { ...snapshot.propFirmRisk, asOf: new Date(now - 31_000).toISOString() } };
  assert.deepEqual((await preflightPropFirmOrder({ brokerRegistry: registryFor({ loadSnapshot: async () => stale }), scope, policy, candidate, now })).reasons, ["STALE_ACCOUNT_SNAPSHOT"]);
  assert.ok((await preflightPropFirmOrder({ brokerRegistry: registryFor({ loadSnapshot: async () => snapshot }), scope, policy, candidate: { ...candidate, strategy: "SCALPING" }, now })).reasons.includes("SCALPING_NOT_PERMITTED"));
});

test("fails closed when a custom adapter returns telemetry for a different top-level account", async () => {
  for (const mismatch of [
    { userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
    { broker: "OTHER_MT5" },
    { accountRef: "another-account" },
    { accountMode: "REAL" },
    { connected: false }
  ]) {
    const result = await preflightPropFirmOrder({
      brokerRegistry: registryFor({ loadSnapshot: async () => ({ ...snapshot, ...mismatch }) }),
      scope, policy, candidate, now
    });
    assert.deepEqual(result.reasons, ["BROKER_SNAPSHOT_ACCOUNT_IDENTITY_MISMATCH"]);
  }
});
