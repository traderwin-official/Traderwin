import test from "node:test";
import assert from "node:assert/strict";
import {
  createRealTradingAuthorization,
  isActiveMembership,
  isCurrentRealTradingAuthorization,
  isFreshRealBrokerConnection,
  restoreRealTradingAuthorization,
  validateRealAuthorization
} from "../lib/real-account-authorization.js";

const now = 1_800_000_000_000;
const scope = { userId: "user-1", accountMode: "REAL", broker: "EXNESS_MT5", accountRef: "123456" };
const profile = {
  account_mode: "REAL", real_trading_enabled: true,
  real_risk_acknowledged_at: new Date(now - 1000).toISOString()
};
const subscription = {
  id: "subscription-1", service_code: "REAL_TRADING", status: "ACTIVE",
  starts_at: new Date(now - 60_000).toISOString(),
  ends_at: new Date(now + 86_400_000).toISOString()
};
const connection = {
  provider: "EXNESS_MT5", external_account_id: "123456", account_mode: "REAL",
  connection_status: "CONNECTED", verified_at: new Date(now - 30_000).toISOString(),
  account_currency: "USD", capabilities: { liveValuationVerified: true }
};

test("REAL authorization rejects oversized account references and future risk acknowledgements", () => {
  assert.equal(createRealTradingAuthorization({
    profile, subscription, connection,
    scope: { ...scope, accountRef: "x".repeat(161) },
    userConfirmed: true, featureEnabled: true, now
  }).reason, "INVALID_REAL_ACCOUNT_SCOPE");
  assert.equal(createRealTradingAuthorization({
    profile: { ...profile, real_risk_acknowledged_at: new Date(now + 1).toISOString() },
    subscription, connection, scope, userConfirmed: true, featureEnabled: true, now
  }).reason, "REAL_ACCOUNT_NOT_RELEASED_OR_RISK_NOT_ACKNOWLEDGED");
});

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
  assert.equal(validateRealAuthorization(result.authorization, { ...scope, userId: "" }, now).ok, false);
  assert.equal(validateRealAuthorization(result.authorization, { ...scope, broker: "" }, now).ok, false);
  assert.equal(validateRealAuthorization({ ...result.authorization, userId: "" }, scope, now).ok, false);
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

test("persisted REAL authorization is rehydrated only for the exact active account", () => {
  const created = createRealTradingAuthorization({
    profile, subscription, connection, scope, userConfirmed: true, featureEnabled: true, now
  }).authorization;
  const row = {
    status: "ACTIVE", user_id: scope.userId, broker: scope.broker,
    account_ref: scope.accountRef, user_confirmed_at: created.authorizedAt,
    connection_verified_at: created.connectionVerifiedAt,
    authorized_at: created.authorizedAt, expires_at: created.expiresAt,
    subscription_id: created.subscriptionId
  };
  const restored = restoreRealTradingAuthorization(row, scope, now);
  assert.equal(restored.ok, true);
  assert.equal(validateRealAuthorization(restored.authorization, scope, now).ok, true);
  assert.equal(restoreRealTradingAuthorization({ ...row, status: "REVOKED" }, scope, now).ok, false);
  assert.equal(restoreRealTradingAuthorization(row, { ...scope, broker: "FXPRO_MT4" }, now).ok, false);
});

test("REAL authorization is blocked until live USD valuation has been verified", () => {
  const result = createRealTradingAuthorization({
    profile, subscription, connection: {
      ...connection, capabilities: { accountDiscoveryVerified: true, liveValuationVerified: false }
    }, scope, userConfirmed: true, featureEnabled: true, now
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "REAL_LIVE_USD_VALUATION_NOT_VERIFIED");
  const nonUsd = createRealTradingAuthorization({
    profile, subscription, connection: {
      ...connection, account_currency: "EUR",
      capabilities: { liveValuationVerified: true }
    }, scope, userConfirmed: true, featureEnabled: true, now
  });
  assert.equal(nonUsd.reason, "REAL_ACCOUNT_USD_VALUATION_REQUIRED");
});


test("persisted authorization status requires current subscription, fresh broker connection and verified USD valuation", () => {
  const created = createRealTradingAuthorization({
    profile, subscription, connection, scope, userConfirmed: true, featureEnabled: true, now
  }).authorization;
  const record = {
    status: "ACTIVE", user_id: scope.userId, broker: scope.broker,
    account_ref: scope.accountRef, user_confirmed_at: created.authorizedAt,
    connection_verified_at: created.connectionVerifiedAt,
    authorized_at: created.authorizedAt, expires_at: created.expiresAt,
    subscription_id: created.subscriptionId
  };
  const args = { record, subscription, connection, scope, now };
  assert.equal(isCurrentRealTradingAuthorization(args), true);
  assert.equal(isCurrentRealTradingAuthorization({
    ...args, subscription: { ...subscription, status: "CANCELLED" }
  }), false);
  assert.equal(isCurrentRealTradingAuthorization({
    ...args, subscription: { ...subscription, id: "different-subscription" }
  }), false);
  assert.equal(isCurrentRealTradingAuthorization({
    ...args, connection: { ...connection, last_verified_at: new Date(now - 86_400_001).toISOString() }
  }), false);
  assert.equal(isCurrentRealTradingAuthorization({
    ...args, connection: { ...connection, capabilities: { liveValuationVerified: false } }
  }), false);
  assert.equal(isCurrentRealTradingAuthorization({
    ...args, record: { ...record, status: "REVOKED" }
  }), false);
});