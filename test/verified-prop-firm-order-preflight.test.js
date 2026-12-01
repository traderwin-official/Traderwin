import test from "node:test";
import assert from "node:assert/strict";
import { preflightVerifiedPropFirmOrder } from "../lib/verified-prop-firm-order-preflight.js";

const now = Date.now();
const scope = {
  userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  broker: "EXAMPLE_MT5", accountRef: "funded-123",
  accountMode: "DEMO", firmName: "Example Funding", programName: "Two Phase", accountStage: "EVALUATION"
};
const policy = {
  firmName: scope.firmName, accountMode: scope.accountMode,
  maxDailyLossPct: 5, maxOverallLossPct: 10,
  maxRiskPerTradePct: 1, maxTotalOpenRiskPct: 3,
  dailyLossBasis: "START_OF_DAY_EQUITY", overallLossBasis: "INITIAL_BALANCE",
  maxOpenPositions: 4, allowEAs: true, allowScalping: false,
  allowNewsTrading: false, allowWeekendHolding: true, policyVersion: "terms-2026-11"
};
const profile = {
  id: "profile-1", user_id: scope.userId, broker_code: scope.broker,
  broker_account_ref: scope.accountRef, account_mode: scope.accountMode,
  firm_name: scope.firmName, program_name: scope.programName, account_stage: scope.accountStage,
  policy_rules: policy, rules_source_url: "https://firm.example/rules",
  rules_terms_version: "terms-2026-11", status: "VERIFIED", rules_source_reviewed: true,
  reviewed_at: new Date(now - 1000).toISOString(),
  reviewed_by: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
};
const candidate = {
  riskPct: 0.5, strategy: "STANDARD", usesEA: false,
  duringRestrictedNews: false, holdsOverWeekend: false
};
const snapshot = {
  connected: true, userId: scope.userId, broker: scope.broker, accountRef: scope.accountRef,
  accountMode: scope.accountMode,
  propFirmRisk: {
    verified: true, userId: scope.userId, broker: scope.broker,
    accountRef: scope.accountRef, accountMode: scope.accountMode,
    dailyDrawdownPct: 1, overallDrawdownPct: 2, openRiskPct: 0.5,
    openPositions: 1, asOf: new Date(now - 1000).toISOString(), maxAgeMs: 30000
  }
};
function mockDb(data, error = null) {
  const filters = [];
  const query = {
    select(value) { this.selected = value; return this; },
    eq(key, value) { filters.push([key, value]); return this; },
    async maybeSingle() { return { data, error }; }
  };
  return { db: { from(name) { assert.equal(name, "prop_firm_account_profiles"); return query; } }, filters };
}
const registry = { get: code => code === scope.broker ? { loadSnapshot: async () => snapshot } : null };

test("uses only the verified profile matching the exact member, broker, account, mode and programme", async () => {
  const { db, filters } = mockDb(profile);
  const result = await preflightVerifiedPropFirmOrder({ db, brokerRegistry: registry, scope, candidate, now });
  assert.equal(result.allowed, true);
  for (const [key, value] of Object.entries({
    user_id: scope.userId, broker_code: scope.broker,
    broker_account_ref: scope.accountRef, account_mode: scope.accountMode,
    firm_name: scope.firmName, program_name: scope.programName, account_stage: scope.accountStage, status: "VERIFIED"
  })) assert.ok(filters.some(([actualKey, actualValue]) => actualKey === key && actualValue === value));
});

test("fails closed when the profile is pending, missing, stale in review metadata or for another account", async () => {
  for (const changed of [
    null,
    { ...profile, status: "PENDING" },
    { ...profile, broker_account_ref: "different-account" },
    { ...profile, account_stage: "FUNDED" },
    { ...profile, reviewed_by: null },
    { ...profile, rules_source_reviewed: false },
    { ...profile, reviewed_at: null },
    { ...profile, rules_source_url: "http://insecure.example/rules" }
  ]) {
    const { db } = mockDb(changed);
    const result = await preflightVerifiedPropFirmOrder({ db, brokerRegistry: registry, scope, candidate, now });
    assert.equal(result.allowed, false);
  }
});

test("fails closed on database errors and never accepts a caller-supplied policy", async () => {
  const { db } = mockDb(null, new Error("database unavailable"));
  const result = await preflightVerifiedPropFirmOrder({ db, brokerRegistry: registry, scope, candidate, policy, now });
  assert.deepEqual(result.reasons, ["PROP_FIRM_PROFILE_LOOKUP_FAILED"]);
});

test("rejects a verified profile whose stored policy does not match its account identity", async () => {
  const { db } = mockDb({ ...profile, policy_rules: { ...policy, firmName: "Different Firm" } });
  const result = await preflightVerifiedPropFirmOrder({ db, brokerRegistry: registry, scope, candidate, now });
  assert.deepEqual(result.reasons, ["VERIFIED_PROP_FIRM_POLICY_INVALID"]);
});
