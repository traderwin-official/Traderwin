import test from "node:test";
import assert from "node:assert/strict";
import { validateMt4PortfolioPayload, validateMt4CloseRequest, validateMt4RealAuthorization } from "../lib/mt4-bridge-contract.js";

const scope = {
  userId: "user-1", accountMode: "DEMO", broker: "FXPRO_MT4", accountRef: "demo-42"
};
const payload = {
  userId: "user-1", broker: "FXPRO_MT4", accountRef: "demo-42", accountMode: "DEMO",
  connected: true, quoteSource: "MT4_TERMINAL",
  asOf: new Date(1_000_000).toISOString(), maxQuoteAgeMs: 3000,
  emergency: {
    marketDataConnected: true, brokerConnected: true, killSwitchActive: false,
    brokerHeartbeatAsOf: new Date(1_000_000).toISOString()
  },
  positions: [{
    ticket: 5678, broker: "FXPRO_MT4", accountRef: "demo-42",
    accountMode: "DEMO", source: "BOT", symbol: "XAUUSD",
    direction: "SELL", volume: 0.02,
    unrealizedProfitUsd: 3.25, valuationStatus: "VERIFIED"
  }]
};

test("accepts fresh, identity-matched MT4 DEMO portfolio and normalizes USD P&L", () => {
  const result = validateMt4PortfolioPayload(payload, scope, { now: 1_000_000 });
  assert.equal(result.ok, true);
  assert.equal(result.snapshot.positions[0].broker, "FXPRO_MT4");
  assert.equal(result.snapshot.positions[0].profitUsd, 3.25);
  assert.equal(result.snapshot.positions[0].profitCurrency, "USD");
});

test("rejects REAL, non-MT4 and mismatched account scopes", () => {
  assert.equal(validateMt4PortfolioPayload(payload, { ...scope, accountMode: "REAL" }).ok, false);
  assert.equal(validateMt4PortfolioPayload(payload, { ...scope, broker: "FXPRO_MT5" }).ok, false);
  assert.equal(validateMt4PortfolioPayload(payload, { ...scope, accountRef: "other" }).ok, false);
});

test("rejects stale/future quotes, stale heartbeat and unverified positions", () => {
  assert.equal(validateMt4PortfolioPayload({
    ...payload, asOf: new Date(990_000).toISOString()
  }, scope, { now: 1_000_000 }).reason, "STALE_MT4_QUOTES");
  assert.equal(validateMt4PortfolioPayload({
    ...payload, asOf: new Date(1_000_001).toISOString()
  }, scope, { now: 1_000_000 }).ok, false);
  assert.equal(validateMt4PortfolioPayload({
    ...payload, emergency: {
      ...payload.emergency, brokerHeartbeatAsOf: new Date(900_000).toISOString()
    }
  }, scope, { now: 1_000_000 }).reason, "MT4_HEARTBEAT_OR_EMERGENCY_STATE_INVALID");
  assert.equal(validateMt4PortfolioPayload({
    ...payload, positions: [{
      ...payload.positions[0], valuationStatus: "UNVERIFIED"
    }]
  }, scope, { now: 1_000_000 }).reason, "UNVERIFIED_MT4_POSITION_OR_USD_VALUATION");
});

test("MT4 close request is DEMO-only, account-scoped and idempotent", () => {
  const position = {
    accountMode: "DEMO", broker: "FXPRO_MT4", accountRef: "demo-42",
    brokerPositionId: "5678", source: "BOT"
  };
  const result = validateMt4CloseRequest(position, {
    broker: "FXPRO_MT4", accountRef: "demo-42",
    idempotencyKey: "demo:fxpro:5678", reason: "RISK_GUARD"
  });
  assert.equal(result.ok, true);
  assert.equal(result.request.ticket, "5678");
  assert.equal(result.request.expectedPositionSource, "BOT");
  assert.equal(validateMt4CloseRequest({
    ...position, accountMode: "REAL"
  }, {
    broker: "FXPRO_MT4", accountRef: "demo-42",
    idempotencyKey: "x", reason: "test"
  }).ok, false);
  assert.equal(validateMt4CloseRequest(position, {
    broker: "FXPRO_MT4", accountRef: "another-account",
    idempotencyKey: "x", reason: "test"
  }).ok, false);
});


const realScope = { ...scope, accountMode: "REAL", accountRef: "live-42" };
const realAuthorization = {
  enabled: true, userConfirmed: true, connectionVerified: true,
  userId: "user-1", broker: "FXPRO_MT4", accountRef: "live-42",
  authorizedAt: new Date(1_000_000).toISOString(),
  expiresAt: new Date(1_600_000).toISOString()
};
const realPayload = {
  ...payload, accountMode: "REAL", accountRef: "live-42",
  positions: [{
    ...payload.positions[0], accountMode: "REAL", accountRef: "live-42",
    liveValuationVerified: true
  }]
};

test("supports REAL portfolio monitoring only with short-lived, account-bound authorization", () => {
  assert.equal(validateMt4PortfolioPayload(realPayload, realScope, {
    now: 1_001_000, realAuthorization
  }).ok, true);
  assert.equal(validateMt4PortfolioPayload(realPayload, realScope, {
    now: 1_100_000
  }).reason, "REAL_ACCOUNT_NOT_AUTHORIZED");
  assert.equal(validateMt4PortfolioPayload(realPayload, {
    ...realScope, accountRef: "different-live-account"
  }, { now: 1_001_000, realAuthorization }).ok, false);
  assert.equal(validateMt4PortfolioPayload({
    ...realPayload,
    positions: [{ ...realPayload.positions[0], liveValuationVerified: false }]
  }, realScope, { now: 1_100_000, realAuthorization }).ok, false);
});

test("REAL authorization expires, cannot be future-dated and is limited to 15 minutes", () => {
  assert.equal(validateMt4RealAuthorization(realAuthorization, realScope, 1_700_000).ok, false);
  assert.equal(validateMt4RealAuthorization({
    ...realAuthorization, authorizedAt: new Date(1_200_000).toISOString()
  }, realScope, 1_100_000).ok, false);
  assert.equal(validateMt4RealAuthorization({
    ...realAuthorization, expiresAt: new Date(2_000_000).toISOString()
  }, realScope, 1_100_000).ok, false);
});

test("REAL close requires account-bound authorization and explicit live action confirmation", () => {
  const position = {
    accountMode: "REAL", broker: "FXPRO_MT4", accountRef: "live-42",
    brokerPositionId: "9876", source: "BOT"
  };
  const args = {
    broker: "FXPRO_MT4", accountRef: "live-42", idempotencyKey: "live:fxpro:9876",
    reason: "RISK_GUARD", realAuthorization, scope: realScope, now: 1_001_000
  };
  assert.equal(validateMt4CloseRequest(position, args).reason,
    "REAL_CLOSE_REQUIRES_EXPLICIT_LIVE_CONFIRMATION");
  assert.equal(validateMt4CloseRequest(position, {
    ...args, liveActionConfirmed: true
  }).ok, true);
  assert.equal(validateMt4CloseRequest(position, {
    ...args, liveActionConfirmed: true, killSwitchActive: true
  }).ok, false);
});


test("rejects MT4 snapshots returned for a different authenticated user", () => {
  assert.equal(validateMt4PortfolioPayload({ ...payload, userId: "another-user" }, scope, { now: 1_000_000 }).reason,
    "UNVERIFIED_MT4_ACCOUNT_OR_SNAPSHOT");
});
