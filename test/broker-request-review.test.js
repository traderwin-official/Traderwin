import test from "node:test";
import assert from "node:assert/strict";
import { normalizeBrokerRequestReview, parseBrokerRequestReviewers } from "../lib/broker-request-review.js";

const validId = "8a4e2f30-7f29-4d1b-9a10-2d1c4f5a6b70";

test("allows only non-connection review states", () => {
  for (const status of ["REVIEWING", "NEEDS_BRIDGE", "REJECTED"]) {
    const result = normalizeBrokerRequestReview({ requestId: validId, status, note: "Awaiting a compatible demo bridge." });
    assert.equal(result.ok, true);
    assert.equal(result.review.status, status);
  }
  assert.equal(normalizeBrokerRequestReview({ requestId: validId, status: "CONNECTED" }).reason, "INVALID_REVIEW_STATUS");
  assert.equal(normalizeBrokerRequestReview({ requestId: validId, status: "VERIFIED" }).reason, "INVALID_REVIEW_STATUS");
});

test("rejects invalid IDs, oversized notes and credential-like extra fields", () => {
  assert.equal(normalizeBrokerRequestReview({ requestId: "not-an-id", status: "REVIEWING" }).reason, "INVALID_REQUEST_ID");
  assert.equal(normalizeBrokerRequestReview({ requestId: validId, status: "REVIEWING", note: "x".repeat(501) }).reason, "INVALID_REVIEW_NOTE");
  assert.equal(normalizeBrokerRequestReview({ requestId: validId, status: "REVIEWING", password: "secret" }).reason, "UNSUPPORTED_FIELDS");
});

test("reviewer allowlist parses unique UUIDs and fails closed on invalid configuration", () => {
  assert.deepEqual(parseBrokerRequestReviewers(validId + "," + validId), [validId]);
  assert.deepEqual(parseBrokerRequestReviewers(""), []);
  assert.throws(() => parseBrokerRequestReviewers("not-a-user-id"), /invalid user ID/i);
});
