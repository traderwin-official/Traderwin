import test from "node:test";
import assert from "node:assert/strict";
import { assertMt5ModeActionAllowed } from "../lib/mt5-account-mode-policy.js";
import {
  createMt5OrderLifecycleRecord,
  applyMt5OrderLifecycleEvent,
  getMt5OrderRecoveryAction
} from "../lib/mt5-order-lifecycle.js";

const intent = Object.freeze({
  broker: "MT5", accountMode: "DEMO", accountRef: "mt5-demo-1",
  symbol: "XAUUSD.a", side: "BUY", orderType: "MARKET", volume: 0.10,
  requestedPrice: 2350.20, stopLoss: 2349.50, takeProfit: 2351.50,
  quoteAsOf: "2026-11-29T18:00:00.000Z", spreadPoints: 20,
  requiresBrokerRevalidation: true, executionAuthorized: false
});
const at = "2026-11-29T18:00:00.000Z";

function makeRecord(overrides = {}) {
  return createMt5OrderLifecycleRecord({
    accountRef: "mt5-demo-1", accountMode: "DEMO",
    clientOrderId: "ytfx-demo-order-0001",
    idempotencyKey: "ytfx:demo:mt5:order:0001",
    intent, createdAt: at, ...overrides
  });
}
function event(type, extra = {}) {
  return {
    type, at: "2026-11-29T18:00:01.000Z",
    accountMode: "DEMO", accountRef: "mt5-demo-1",
    clientOrderId: "ytfx-demo-order-0001",
    source: type.startsWith("BROKER_") ? "BROKER" : "INTERNAL",
    ...extra
  };
}

test("creates a non-executable DEMO order lifecycle record", () => {
  const record = makeRecord();
  assert.equal(record.status, "PREPARED");
  assert.equal(record.filledVolume, 0);
  assert.equal(record.submissionAttempts, 0);
  assert.equal(record.executionAuthorized, undefined);
  assert.equal(getMt5OrderRecoveryAction(record), "DEMO_EXECUTION_DISABLED");
});

test("rejects mismatched account and executable intent", () => {
  assert.throws(() => makeRecord({ accountRef: "other" }), /validated/);
  assert.throws(() => makeRecord({
    intent: { ...intent, executionAuthorized: true }
  }), /validated/);
});

test("uses the same non-executable lifecycle for REAL without unlocking REAL actions", () => {
  const realIntent = Object.freeze({ ...intent, accountMode: "REAL", accountRef: "mt5-real-1" });
  const real = makeRecord({
    accountMode: "REAL", accountRef: "mt5-real-1", intent: realIntent,
    clientOrderId: "ytfx-real-order-0001",
    idempotencyKey: "ytfx:real:mt5:order:0001"
  });
  assert.equal(real.accountMode, "REAL");
  assert.equal(real.status, "PREPARED");
  assert.equal(real.submissionAttempts, 0);
  assert.equal(getMt5OrderRecoveryAction(real), "REAL_LOCKED");
  assert.throws(() => applyMt5OrderLifecycleEvent(real, event("SUBMISSION_STARTED")), /REAL MT5 order lifecycle is locked/);
  assert.throws(() => assertMt5ModeActionAllowed(real.accountMode, "SUBMIT"), /REAL execution requires/);
  assert.throws(() => makeRecord({ accountMode: "REAL" }), /validated/);
});

test("rejects corrupted persisted fill and broker-deal invariants", () => {
  const record = makeRecord();
  assert.throws(() => getMt5OrderRecoveryAction({
    ...record, brokerDealIds: ["deal-1", "deal-1"]
  }), /Invalid MT5 account-mode order lifecycle record/);
  assert.throws(() => getMt5OrderRecoveryAction({
    ...record, status: "FILLED", filledVolume: record.requestedVolume
  }), /Invalid MT5 account-mode order lifecycle record/);
  assert.throws(() => getMt5OrderRecoveryAction({
    ...record, status: "PARTIALLY_FILLED", filledVolume: 0.04,
    averageFillPrice: 2350.25, brokerOrderId: "broker-123",
    brokerDealIds: []
  }), /Invalid MT5 account-mode order lifecycle record/);
});

test("submission can start only once; timeout becomes UNKNOWN and requires reconciliation", () => {
  const prepared = makeRecord();
  const submitting = applyMt5OrderLifecycleEvent(prepared, event("SUBMISSION_STARTED"));
  assert.equal(submitting.status, "SUBMITTING");
  assert.equal(submitting.submissionAttempts, 1);
  assert.equal(getMt5OrderRecoveryAction(submitting), "RECONCILE_BY_CLIENT_ORDER_ID");

  const unknown = applyMt5OrderLifecycleEvent(submitting, event("TRANSPORT_TIMEOUT"));
  assert.equal(unknown.status, "UNKNOWN");
  assert.equal(getMt5OrderRecoveryAction(unknown), "RECONCILE_BY_CLIENT_ORDER_ID");
  assert.throws(() => applyMt5OrderLifecycleEvent(
    unknown, event("BROKER_ACCEPTED", { brokerOrderId: "broker-1" })
  ), /must be reconciled/);
  assert.throws(() => applyMt5OrderLifecycleEvent(
    unknown, event("SUBMISSION_STARTED")
  ), /must be reconciled/);
});

test("reconciles an UNKNOWN order to accepted and never marks acceptance as a fill", () => {
  const submitting = applyMt5OrderLifecycleEvent(makeRecord(), event("SUBMISSION_STARTED"));
  const unknown = applyMt5OrderLifecycleEvent(submitting, event("TRANSPORT_TIMEOUT"));
  const accepted = applyMt5OrderLifecycleEvent(unknown, event("BROKER_ACCEPTED", {
    source: "BROKER_RECONCILIATION", brokerOrderId: "broker-123"
  }));
  assert.equal(accepted.status, "ACCEPTED");
  assert.equal(accepted.filledVolume, 0);
  assert.equal(accepted.brokerOrderId, "broker-123");
});

test("tracks partial fills monotonically and only marks FILLED at full requested volume", () => {
  const submitting = applyMt5OrderLifecycleEvent(makeRecord(), event("SUBMISSION_STARTED"));
  const partial = applyMt5OrderLifecycleEvent(submitting, event("BROKER_PARTIAL_FILL", {
    brokerOrderId: "broker-123", brokerDealId: "deal-1",
    filledVolume: 0.04, averageFillPrice: 2350.25
  }));
  assert.equal(partial.status, "PARTIALLY_FILLED");
  assert.equal(partial.filledVolume, 0.04);
  assert.throws(() => applyMt5OrderLifecycleEvent(partial, event("BROKER_PARTIAL_FILL", {
    brokerOrderId: "broker-123", brokerDealId: "deal-older",
    filledVolume: 0.03, averageFillPrice: 2350.24
  })), /required/);
  assert.throws(() => applyMt5OrderLifecycleEvent(partial, event("BROKER_FILLED", {
    brokerOrderId: "broker-123", brokerDealId: "deal-incomplete",
    filledVolume: 0.08, averageFillPrice: 2350.25
  })), /entire requested/);
  const filled = applyMt5OrderLifecycleEvent(partial, event("BROKER_FILLED", {
    brokerOrderId: "broker-123", brokerDealId: "deal-2",
    filledVolume: 0.10, averageFillPrice: 2350.27
  }));
  assert.equal(filled.status, "FILLED");
  assert.deepEqual(filled.brokerDealIds, ["deal-1", "deal-2"]);
  assert.equal(getMt5OrderRecoveryAction(filled), "NO_ACTION");
});

test("requires unique broker deal IDs for every incremental fill", () => {
  const submitting = applyMt5OrderLifecycleEvent(makeRecord(), event("SUBMISSION_STARTED"));
  const partial = applyMt5OrderLifecycleEvent(submitting, event("BROKER_PARTIAL_FILL", {
    brokerOrderId: "broker-123", brokerDealId: "deal-unique",
    filledVolume: 0.04, averageFillPrice: 2350.25
  }));
  assert.throws(() => applyMt5OrderLifecycleEvent(partial, event("BROKER_PARTIAL_FILL", {
    brokerOrderId: "broker-123", brokerDealId: "deal-unique",
    filledVolume: 0.06, averageFillPrice: 2350.26
  })), /cannot contribute fill volume more than once/);
  assert.throws(() => applyMt5OrderLifecycleEvent(partial, event("BROKER_FILLED", {
    brokerOrderId: "broker-123", filledVolume: 0.10, averageFillPrice: 2350.27
  })), /deal ID are required/);
});

test("requires reconciliation before resolving a timed-out order as rejected or cancelled", () => {
  const submitting = applyMt5OrderLifecycleEvent(makeRecord(), event("SUBMISSION_STARTED"));
  const unknown = applyMt5OrderLifecycleEvent(submitting, event("TRANSPORT_TIMEOUT"));
  assert.throws(() => applyMt5OrderLifecycleEvent(unknown, event("BROKER_REJECTED", {
    reason: "No margin"
  })), /must be reconciled/);
  const rejected = applyMt5OrderLifecycleEvent(unknown, event("BROKER_REJECTED", {
    source: "BROKER_RECONCILIATION", reason: "No margin"
  }));
  assert.equal(rejected.status, "REJECTED");
  assert.equal(getMt5OrderRecoveryAction(rejected), "NO_ACTION");
});

test("rejects lifecycle evidence from another account or client order", () => {
  const submitting = applyMt5OrderLifecycleEvent(makeRecord(), event("SUBMISSION_STARTED"));
  for (const patch of [
    { accountMode: "REAL" },
    { accountRef: "mt5-demo-other" },
    { clientOrderId: "ytfx-demo-order-forged" }
  ]) {
    assert.throws(() => applyMt5OrderLifecycleEvent(submitting, event("TRANSPORT_TIMEOUT", patch)), /mismatch/);
  }
  assert.throws(() => applyMt5OrderLifecycleEvent(submitting, event("BROKER_ACCEPTED", {
    source: "UNTRUSTED", brokerOrderId: "broker-1"
  })), /trusted broker source/);
});

test("rejects out-of-order lifecycle evidence and changing broker order identity", () => {
  const submitting = applyMt5OrderLifecycleEvent(makeRecord(), event("SUBMISSION_STARTED"));
  assert.throws(() => applyMt5OrderLifecycleEvent(submitting, {
    ...event("TRANSPORT_TIMEOUT"),
    at: "2026-11-29T18:00:00.500Z"
  }), /timeline backwards/);

  const accepted = applyMt5OrderLifecycleEvent(submitting, event("BROKER_ACCEPTED", {
    brokerOrderId: "broker-stable-1"
  }));
  assert.throws(() => applyMt5OrderLifecycleEvent(accepted, event("BROKER_PARTIAL_FILL", {
    brokerOrderId: "broker-different-2", filledVolume: 0.04,
    averageFillPrice: 2350.25, brokerDealId: "deal-1"
  })), /identity cannot change/);
});

test("freezes broker deal identity collections returned by lifecycle transitions", () => {
  const submitting = applyMt5OrderLifecycleEvent(makeRecord(), event("SUBMISSION_STARTED"));
  const partial = applyMt5OrderLifecycleEvent(submitting, event("BROKER_PARTIAL_FILL", {
    brokerOrderId: "broker-123", brokerDealId: "deal-1",
    filledVolume: 0.04, averageFillPrice: 2350.25
  }));
  assert.equal(Object.isFrozen(partial.brokerDealIds), true);
  assert.throws(() => partial.brokerDealIds.push("forged-deal"), TypeError);
});

test("terminal states cannot be rewritten and duplicate acknowledgement is harmless", () => {
  const submitting = applyMt5OrderLifecycleEvent(makeRecord(), event("SUBMISSION_STARTED"));
  const filled = applyMt5OrderLifecycleEvent(submitting, event("BROKER_FILLED", {
    brokerOrderId: "broker-123", brokerDealId: "deal-terminal",
    filledVolume: 0.10, averageFillPrice: 2350.25
  }));
  assert.equal(applyMt5OrderLifecycleEvent(filled, event("DUPLICATE_ACK", {
    clientOrderId: filled.clientOrderId
  })), filled);
  assert.throws(() => applyMt5OrderLifecycleEvent(filled, event("BROKER_CANCELLED")), /Terminal/);
});
