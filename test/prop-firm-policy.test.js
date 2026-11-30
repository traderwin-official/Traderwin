import test from "node:test";
import assert from "node:assert/strict";
import { normalizePropFirmPolicy, evaluatePropFirmTrade } from "../lib/prop-firm-policy.js";

const now = Date.now();
const policy = {
  firmName: "Example Funding",
  accountMode: "DEMO",
  maxDailyLossPct: 5,
  maxOverallLossPct: 10,
  maxRiskPerTradePct: 1,
  maxTotalOpenRiskPct: 3,
  dailyLossBasis: "START_OF_DAY_EQUITY",
  overallLossBasis: "INITIAL_BALANCE",
  maxOpenPositions: 4,
  allowEAs: true,
  allowScalping: false,
  allowNewsTrading: false,
  allowWeekendHolding: true,
  policyVersion: "rules-reviewed-2026-11-30"
};
const state = {
  accountMode: "DEMO", dailyDrawdownPct: 1, overallDrawdownPct: 2,
  openRiskPct: 0.5, openPositions: 1, snapshotVerified: true,
  asOf: new Date(now - 1000).toISOString(), maxAgeMs: 30_000
};
const candidate = {
  riskPct: 0.5, strategy: "STANDARD", usesEA: true,
  duringRestrictedNews: false, holdsOverWeekend: false
};

test("normalizes explicit firm rules without assuming firm defaults", () => {
  const result = normalizePropFirmPolicy(policy);
  assert.equal(result.ok, true);
  assert.equal(result.policy.allowScalping, false);
  assert.equal(result.policy.maxDailyLossPct, 5);
});

test("blocks missing, invalid or inconsistent policy limits", () => {
  assert.equal(normalizePropFirmPolicy(null).ok, false);
  assert.equal(normalizePropFirmPolicy({ ...policy, maxDailyLossPct: 0 }).ok, false);
  assert.equal(normalizePropFirmPolicy({ ...policy, maxRiskPerTradePct: 6 }).reason, "RISK_LIMITS_INCONSISTENT");
});

test("allows a trade only with a fresh verified account snapshot", () => {
  assert.equal(evaluatePropFirmTrade(policy, state, candidate, now).allowed, true);
});

test("blocks stale and future-dated snapshots", () => {
  assert.deepEqual(evaluatePropFirmTrade(policy, { ...state, asOf: new Date(now - 31_000).toISOString() }, candidate, now).reasons, ["STALE_ACCOUNT_SNAPSHOT"]);
  assert.deepEqual(evaluatePropFirmTrade(policy, { ...state, asOf: new Date(now + 1_000).toISOString() }, candidate, now).reasons, ["STALE_ACCOUNT_SNAPSHOT"]);
});

test("blocks scalping, EA, news and weekend actions when the firm's rules forbid them", () => {
  assert.ok(evaluatePropFirmTrade(policy, state, { ...candidate, strategy: "SCALPING" }, now).reasons.includes("SCALPING_NOT_PERMITTED"));
  assert.ok(evaluatePropFirmTrade({ ...policy, allowEAs: false }, state, candidate, now).reasons.includes("EA_NOT_PERMITTED"));
  assert.ok(evaluatePropFirmTrade(policy, state, { ...candidate, duringRestrictedNews: true }, now).reasons.includes("NEWS_TRADING_NOT_PERMITTED"));
  assert.ok(evaluatePropFirmTrade({ ...policy, allowWeekendHolding: false }, state, { ...candidate, holdsOverWeekend: true }, now).reasons.includes("WEEKEND_HOLDING_NOT_PERMITTED"));
});

test("blocks daily, overall, per-trade, aggregate-risk and position-limit breaches", () => {
  assert.ok(evaluatePropFirmTrade(policy, { ...state, dailyDrawdownPct: 4.8 }, candidate, now).reasons.includes("DAILY_LOSS_LIMIT"));
  assert.ok(evaluatePropFirmTrade(policy, { ...state, overallDrawdownPct: 9.8 }, candidate, now).reasons.includes("OVERALL_DRAWDOWN_LIMIT"));
  assert.ok(evaluatePropFirmTrade(policy, state, { ...candidate, riskPct: 1.1 }, now).reasons.includes("PER_TRADE_RISK_LIMIT"));
  assert.ok(evaluatePropFirmTrade(policy, { ...state, openRiskPct: 2.8 }, candidate, now).reasons.includes("TOTAL_OPEN_RISK_LIMIT"));
  assert.ok(evaluatePropFirmTrade(policy, { ...state, openPositions: 4 }, candidate, now).reasons.includes("MAX_OPEN_POSITIONS"));
});

test("fails closed when account snapshot or restriction flags are not verified", () => {
  assert.deepEqual(evaluatePropFirmTrade(policy, { ...state, snapshotVerified: false }, candidate, now).reasons, ["UNVERIFIED_OR_INVALID_ACCOUNT_STATE"]);
  assert.deepEqual(evaluatePropFirmTrade(policy, { ...state, asOf: undefined }, candidate, now).reasons, ["UNVERIFIED_OR_INVALID_ACCOUNT_STATE"]);
  assert.deepEqual(evaluatePropFirmTrade(policy, state, { ...candidate, duringRestrictedNews: undefined }, now).reasons, ["UNVERIFIED_OR_INVALID_ACCOUNT_STATE"]);
  assert.deepEqual(evaluatePropFirmTrade(policy, { ...state, accountMode: "REAL" }, candidate, now).reasons, ["UNVERIFIED_OR_INVALID_ACCOUNT_STATE"]);
});
