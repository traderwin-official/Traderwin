import test from "node:test";
import assert from "node:assert/strict";
import { normalizePropFirmProfileSubmission, normalizePropFirmProfileReview } from "../lib/prop-firm-profile.js";

const rules = {
  firmName: "Example Funding", accountMode: "DEMO",
  maxDailyLossPct: 5, maxOverallLossPct: 10, maxRiskPerTradePct: 1,
  maxTotalOpenRiskPct: 3, dailyLossBasis: "START_OF_DAY_EQUITY",
  overallLossBasis: "INITIAL_BALANCE", maxOpenPositions: 4,
  allowEAs: true, allowScalping: false, allowNewsTrading: false, allowWeekendHolding: true,
  policyVersion: "2026-12-01"
};
const profile = {
  brokerCode: "EXNESS_MT5", brokerAccountRef: "12345678", accountMode: "DEMO",
  firmName: "Example Funding", programName: "Two Phase Evaluation", accountStage: "EVALUATION",
  rules, rulesSourceUrl: "https://example.com/terms", rulesTermsVersion: "2026-12-01"
};

test("validates and normalizes a scoped profile submission as pending-ready data", () => {
  const result = normalizePropFirmProfileSubmission(profile);
  assert.equal(result.ok, true);
  assert.equal(result.profile.brokerCode, "EXNESS_MT5");
  assert.equal(result.profile.policyRules.accountMode, "DEMO");
  assert.equal(Object.hasOwn(result.profile, "status"), false);
});

test("rejects browser attempts to set verification, ownership or reviewer fields", () => {
  assert.equal(normalizePropFirmProfileSubmission({ ...profile, status: "VERIFIED" }).reason, "UNSUPPORTED_FIELDS");
  assert.equal(normalizePropFirmProfileSubmission({ ...profile, userId: "attacker" }).reason, "UNSUPPORTED_FIELDS");
  assert.equal(normalizePropFirmProfileSubmission({ ...profile, reviewedBy: "attacker" }).reason, "UNSUPPORTED_FIELDS");
});

test("rejects mismatched rules, account modes and unsafe source URLs", () => {
  assert.equal(normalizePropFirmProfileSubmission({ ...profile, rules: { ...rules, accountMode: "REAL" } }).reason, "INVALID_OR_MISMATCHED_RULES");
  assert.equal(normalizePropFirmProfileSubmission({ ...profile, rulesSourceUrl: "http://example.com/terms" }).reason, "INVALID_PROFILE_FIELDS");
  assert.equal(normalizePropFirmProfileSubmission({ ...profile, brokerAccountRef: "" }).reason, "INVALID_PROFILE_FIELDS");
});

test("accepts only bounded reviewer decisions and valid profile IDs", () => {
  const id = "123e4567-e89b-42d3-a456-426614174000";
  assert.deepEqual(normalizePropFirmProfileReview({ profileId: id, decision: "verified", note: "Reviewed terms", sourceReviewed: true }), {
    ok: true, review: { profileId: id, decision: "VERIFIED", note: "Reviewed terms", sourceReviewed: true }
  });
  assert.equal(normalizePropFirmProfileReview({ profileId: id, decision: "VERIFIED" }).reason, "CURRENT_RULES_SOURCE_REVIEW_CONFIRMATION_REQUIRED");
  assert.equal(normalizePropFirmProfileReview({ profileId: id, decision: "VERIFIED", sourceReviewed: true, note: "ok" }).reason, "VERIFICATION_REVIEW_NOTE_REQUIRED");
  assert.equal(normalizePropFirmProfileReview({ profileId: id, decision: "PENDING" }).reason, "INVALID_DECISION");
  assert.equal(normalizePropFirmProfileReview({ profileId: "not-a-uuid", decision: "VERIFIED" }).reason, "INVALID_PROFILE_ID");
  assert.equal(normalizePropFirmProfileReview({ profileId: id, decision: "VERIFIED", isAdmin: true }).reason, "UNSUPPORTED_FIELDS");
});
