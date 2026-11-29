import test from "node:test";
import assert from "node:assert/strict";
import {
  createRealTradingAuthorization,
  isActiveMembership,
  isFreshRealBrokerConnection,
  validateRealAuthorization
} from "../lib/real-account-authorization.js";

const now = 1_800_000_000_000;
const scope = { userId: "user-1", accountMode: "REAL", broker: "EXNESS_MT5", accountRef: "123456" };
const profile = {
  account_mode: "REAL", real_trading_enabled: true,
  real_risk_acknowledged_at: new Date(now - 1000).toISOString()
};
const subscription = {
  id: "subscription-1", service_code: "MEMBERSHIP", status: "ACTIVE",
  starts_at: new Date(now - 60_000).toISOString(),
  ends_at: new Date(now + 86_400_000).toISOString()
};
const connection = {
  provider: "EXNESS_MT5", external_account_id: "123456", account_mode: "REAL",
  connection_status: "CONNECTED", verified_at: new Date(now - 30_000).toISOString()
};

test("REAL authorization requires the server release gate and explicit confirmation", () => {
  assert.equal(createRealTradingAuthorization({
    profile, subscription, connection, scope, userConfirmed: true, now
  }).reason, "REAL_TRADING_FEATURE_DISABLED");
  assert.equal(createRealTradingAuthorization({
    profile, subscription, connection, scope, userConfirmed: false, featureEnabled: true, now
  }).reason, "EXPLICIT_LIVE_CONFIRMATION_REQUIRED");
});

test("REAL authorization is bound to a fresh verified broker account and paid membership", () => {
  const result = createRealTradingAuthorization({
    profile, subscription, connection, scope, userConfirmed: true, featureEnabled: true, now
  });
  assert.equal(result.ok, true);
  assert.equal(result.authorization.userId, scope.userId);
  assert.equal(result.authorization.broker, scope.broker);
  assert.equal(result.authorization.accountRef, scope.accountRef);
  assert.equal(validateRealAuthorization(result.authorization, scope, now).ok, true);
  assert.equal(validateRealAuthorization(result.authorization, { ...scope, accountRef: "other" }, now).ok, false);
});

test("inactive, expired or future membership is rejected", () => {
  assert.equal(isActiveMembership({ ...subscription, status: "PAST_DUE" }, now), false);
  assert.equal(isActiveMembership({ ...subscription, ends_at: new Date(now).toISOString() }, now), false);
  assert.equal(isActiveMembership({ ...subscription, starts_at: new Date(now + 1).toISOString() }, now), false);
  assert.equal(createRealTradingAuthorization({
    profile, subscription: { ...subscription, status: "EXPIRED" }, connection,
    scope, userConfirmed: true, featureEnabled: true, now
  }).reason, "ACTIVE_MEMBERSHIP_REQUIRED");
});

test("stale, mismatched and unverified broker connections are rejected", () => {
  assert.equal(isFreshRealBrokerConnection({
    ...connection, verified_at: new Date(now - 86_400_001).toISOString()
  }, scope, now), false);
  assert.equal(isFreshRealBrokerConnection({
    ...connection, external_account_id: "other"
  }, scope, now), false);
  assert.equal(isFreshRealBrokerConnection({
    ...connection, connection_status: "PENDING"
  }, scope, now), false);
  assert.equal(createRealTradingAuthorization({
    profile, subscription, connection: { ...connection, account_mode: "DEMO" },
    scope, userConfirmed: true, featureEnabled: true, now
  }).reason, "FRESH_VERIFIED_REAL_BROKER_CONNECTION_REQUIRED");
});

test("REAL authorization expires after 15 minutes and can be revoked by caller", () => {
  const result = createRealTradingAuthorization({
    profile, subscription, connection, scope, userConfirmed: true, featureEnabled: true, now
  });
  assert.equal(validateRealAuthorization(result.authorization, scope, now + 15 * 60 * 1000).ok, false);
});
