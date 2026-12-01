import test from "node:test";
import assert from "node:assert/strict";
import { executeVerifiedPropFirmRealOrder } from "../lib/verified-prop-firm-order-execution.js";

const now = Date.now();
const scope = {
  userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  broker: "EXAMPLE_MT5", accountRef: "funded-real-1", accountMode: "REAL",
  firmName: "Example Funding", programName: "Two Phase", accountStage: "FUNDED"
};
const order = {
  userId: scope.userId, broker: scope.broker, accountRef: scope.accountRef,
  accountMode: "REAL", symbol: "EURUSD", side: "BUY", orderType: "MARKET",
  volume: 0.1, expectedPrice: 1.1, quoteAsOf: new Date(now).toISOString(),
  stopLoss: 1.09, takeProfit: 1.12, clientOrderId: "client-1"
};
const realAuthorization = {
  enabled: true, userConfirmed: true, connectionVerified: true,
  userId: scope.userId, broker: scope.broker, accountRef: scope.accountRef,
  authorizedAt: new Date(now - 1000).toISOString(),
  expiresAt: new Date(now + 60_000).toISOString()
};
const approval = {
  approved: true, userId: scope.userId, broker: scope.broker,
  accountRef: scope.accountRef, accountMode: "REAL", symbol: order.symbol,
  side: order.side, orderType: order.orderType, volume: order.volume,
  stopLoss: order.stopLoss, takeProfit: order.takeProfit,
  instrumentVerified: true, marginAvailable: true, dailyLossClear: true,
  quoteVerified: true, expectedPrice: order.expectedPrice, quoteAsOf: order.quoteAsOf,
  maxLossUsd: 10, maxRiskPct: 0.5, expiresAt: new Date(now + 30_000).toISOString()
};
const policy = {
  firmName: scope.firmName, accountMode: "REAL",
  maxDailyLossPct: 5, maxOverallLossPct: 10,
  maxRiskPerTradePct: 1, maxTotalOpenRiskPct: 3,
  dailyLossBasis: "START_OF_DAY_EQUITY", overallLossBasis: "INITIAL_BALANCE",
  maxOpenPositions: 4, allowEAs: true, allowScalping: false,
  allowNewsTrading: false, allowWeekendHolding: true, policyVersion: "terms-1"
};
const profile = {
  user_id: scope.userId, broker_code: scope.broker, broker_account_ref: scope.accountRef,
  account_mode: "REAL", firm_name: scope.firmName, program_name: scope.programName,
  account_stage: scope.accountStage, policy_rules: policy,
  rules_source_url: "https://firm.example/rules", rules_terms_version: "terms-1",
  status: "VERIFIED", rules_source_reviewed: true,
  reviewed_at: new Date(now - 1000).toISOString(),
  reviewed_by: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
};
const snapshot = {
  connected: true, userId: scope.userId, broker: scope.broker,
  accountRef: scope.accountRef, accountMode: "REAL",
  propFirmRisk: {
    verified: true, userId: scope.userId, broker: scope.broker,
    accountRef: scope.accountRef, accountMode: "REAL",
    dailyDrawdownPct: 1, overallDrawdownPct: 2, openRiskPct: 0.5,
    openPositions: 1, asOf: new Date(now - 500).toISOString(), maxAgeMs: 30_000
  }
};
function dbFor(data = profile) {
  const q = { select() { return this; }, eq() { return this; }, async maybeSingle() { return { data }; } };
  return { from(table) { assert.equal(table, "prop_firm_account_profiles"); return q; } };
}
function setup({ policySnapshot = snapshot, submissionResult = { accepted: true, accountMode: "REAL", orderId: "broker-order-1", clientOrderId: "client-1", status: "ACCEPTED" } } = {}) {
  let submitted = 0;
  let riskCalls = 0;
  const adapter = {
    capabilities: { openReal: true },
    async loadSnapshot() { return policySnapshot; },
    async placeRealOrder(value, options) {
      submitted++;
      assert.equal(value, order);
      assert.equal(options.liveActionConfirmed, true);
      assert.equal(options.riskApproval, approval);
      return submissionResult;
    }
  };
  return {
    submitted: () => submitted, riskCalls: () => riskCalls,
    registry: {
      get: code => code === scope.broker ? adapter : null,
      getCapabilities: code => code === scope.broker ? { openReal: true } : null
    },
    buildRiskApproval: async () => { riskCalls++; return approval; },
    setRiskCalls: value => { riskCalls = value; }
  };
}
const base = {
  db: dbFor(), scope, order, candidate: {
    riskPct: 0.5, strategy: "STANDARD", usesEA: false,
    duringRestrictedNews: false, holdsOverWeekend: false
  },
  realAuthorization, liveActionConfirmed: true, killSwitchActive: false,
  idempotencyKey: "idempotent-1",
  loadCurrentExecutionGuards: async () => ({
    realAuthorization, subscriptionActive: true, connectionVerified: true,
    liveValuationVerified: true, killSwitchActive: false
  }),
  now
};

test("runs verified account policy preflight before trusted risk approval and broker submission", async () => {
  const f = setup();
  const result = await executeVerifiedPropFirmRealOrder({
    ...base, brokerRegistry: f.registry, buildRiskApproval: f.buildRiskApproval
  });
  assert.equal(result.accepted, true);
  assert.equal(result.propFirmPolicyVersion, "terms-1");
  assert.equal(f.riskCalls(), 1);
  assert.equal(f.submitted(), 1);
});

test("never submits when the verified prop-firm profile or telemetry is missing", async () => {
  const f = setup({ policySnapshot: { ...snapshot, propFirmRisk: undefined } });
  const result = await executeVerifiedPropFirmRealOrder({
    ...base, db: dbFor(null), brokerRegistry: f.registry, buildRiskApproval: f.buildRiskApproval
  });
  assert.equal(result.accepted, false);
  assert.equal(f.riskCalls(), 0);
  assert.equal(f.submitted(), 0);
});

test("requires per-order confirmation, inactive kill switch and a current account authorization", async () => {
  const f = setup();
  for (const changed of [
    { liveActionConfirmed: false },
    { killSwitchActive: true },
    { realAuthorization: { ...realAuthorization, expiresAt: new Date(now - 1).toISOString() } }
  ]) {
    const result = await executeVerifiedPropFirmRealOrder({
      ...base, ...changed, brokerRegistry: f.registry, buildRiskApproval: f.buildRiskApproval
    });
    assert.equal(result.accepted, false);
  }
  assert.equal(f.submitted(), 0);
});

test("does not submit if the trusted risk service rejects or returns mismatched approval", async () => {
  const f = setup();
  const rejected = await executeVerifiedPropFirmRealOrder({
    ...base, brokerRegistry: f.registry, buildRiskApproval: async () => null
  });
  assert.deepEqual(rejected.reasons, ["SERVER_RISK_APPROVAL_INVALID"]);
  assert.equal(f.submitted(), 0);
});

test("requires the full persisted authorization shape and an explicitly enabled adapter capability", async () => {
  const f = setup();
  const noUserConfirmation = await executeVerifiedPropFirmRealOrder({
    ...base, realAuthorization: { ...realAuthorization, userConfirmed: false },
    brokerRegistry: f.registry, buildRiskApproval: f.buildRiskApproval
  });
  assert.equal(noUserConfirmation.accepted, false);
  const disabledRegistry = {
    get: code => f.registry.get(code),
    getCapabilities: () => ({ openReal: false })
  };
  const disabled = await executeVerifiedPropFirmRealOrder({
    ...base, brokerRegistry: disabledRegistry, buildRiskApproval: f.buildRiskApproval
  });
  assert.deepEqual(disabled.reasons, ["BROKER_REAL_ORDER_TRANSPORT_NOT_CONFIGURED"]);
  assert.equal(f.submitted(), 0);
});

test("rejects mismatched or expired server risk approvals before submission", async () => {
  const f = setup();
  const mismatched = await executeVerifiedPropFirmRealOrder({
    ...base, brokerRegistry: f.registry,
    buildRiskApproval: async () => ({ ...approval, volume: 9 })
  });
  assert.deepEqual(mismatched.reasons, ["SERVER_RISK_APPROVAL_INVALID"]);
  const expired = await executeVerifiedPropFirmRealOrder({
    ...base, brokerRegistry: f.registry,
    buildRiskApproval: async () => ({ ...approval, expiresAt: new Date(now).toISOString() })
  });
  assert.deepEqual(expired.reasons, ["SERVER_RISK_APPROVAL_INVALID"]);
  assert.equal(f.submitted(), 0);
});

test("rechecks entitlement, broker verification, valuation and kill switch immediately before submission", async () => {
  const f = setup();
  const changed = await executeVerifiedPropFirmRealOrder({
    ...base, brokerRegistry: f.registry, buildRiskApproval: f.buildRiskApproval,
    loadCurrentExecutionGuards: async () => ({
      realAuthorization, subscriptionActive: true, connectionVerified: true,
      liveValuationVerified: true, killSwitchActive: true
    })
  });
  assert.deepEqual(changed.reasons, ["REAL_EXECUTION_GUARDS_CHANGED_OR_UNAVAILABLE"]);
  const expiredDuringRiskCheck = await executeVerifiedPropFirmRealOrder({
    ...base, brokerRegistry: f.registry, buildRiskApproval: f.buildRiskApproval,
    loadCurrentExecutionGuards: async () => ({
      realAuthorization: { ...realAuthorization, expiresAt: new Date(now - 1).toISOString() },
      subscriptionActive: true, connectionVerified: true,
      liveValuationVerified: true, killSwitchActive: false
    })
  });
  assert.deepEqual(expiredDuringRiskCheck.reasons, ["REAL_EXECUTION_GUARDS_CHANGED_OR_UNAVAILABLE"]);
  assert.equal(f.submitted(), 0);
});
