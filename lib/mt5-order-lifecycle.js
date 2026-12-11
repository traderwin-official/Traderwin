import { assertMt5ModeActionAllowed } from "./mt5-account-mode-policy.js";

const validText = value => typeof value === "string" && value.trim().length > 0;
const finite = value => typeof value === "number" && Number.isFinite(value);
const TERMINAL = new Set(["FILLED", "REJECTED", "CANCELLED"]);
const STATES = new Set([
  "PREPARED", "SUBMITTING", "UNKNOWN", "ACCEPTED",
  "PARTIALLY_FILLED", "FILLED", "REJECTED", "CANCELLED"
]);

function assertEventTime(record, event) {
  if (Date.parse(event.at) < Date.parse(record.updatedAt)) {
    throw new Error("MT5 lifecycle events must not move the order timeline backwards.");
  }
}

function assertBrokerOrderIdentity(record, event) {
  if (validText(record.brokerOrderId) && validText(event.brokerOrderId) &&
      record.brokerOrderId !== event.brokerOrderId) {
    throw new Error("MT5 broker order identity cannot change during reconciliation.");
  }
}

function assertRecord(record) {
  const dealIdsValid = Array.isArray(record?.brokerDealIds) &&
    record.brokerDealIds.every(validText) &&
    new Set(record.brokerDealIds).size === record.brokerDealIds.length;
  const fillEvidenceValid = record?.filledVolume === 0
    ? record.averageFillPrice === null && record.brokerDealIds?.length === 0
    : finite(record.averageFillPrice) && record.averageFillPrice > 0 &&
      validText(record.brokerOrderId) && record.brokerDealIds?.length > 0;
  const stateFillValid = record?.status === "FILLED"
    ? record.filledVolume === record.requestedVolume
    : record?.status === "PARTIALLY_FILLED"
      ? record.filledVolume > 0 && record.filledVolume < record.requestedVolume
      : !["PREPARED", "SUBMITTING", "UNKNOWN", "ACCEPTED", "REJECTED"].includes(record?.status) ||
        record.filledVolume === 0;
  if (!record || !["DEMO", "REAL"].includes(record.accountMode) || !validText(record.accountRef) ||
      !validText(record.clientOrderId) || !validText(record.idempotencyKey) ||
      !STATES.has(record.status) || !finite(record.requestedVolume) ||
      record.requestedVolume <= 0 || !finite(record.filledVolume) ||
      record.filledVolume < 0 || record.filledVolume > record.requestedVolume ||
      !validText(record.symbol) || !["BUY", "SELL"].includes(record.side) ||
      !Number.isInteger(record.submissionAttempts) || ![0, 1].includes(record.submissionAttempts) ||
      !dealIdsValid || !fillEvidenceValid || !stateFillValid) {
    throw new TypeError("Invalid MT5 account-mode order lifecycle record.");
  }
}

/**
 * Create a non-executable MT5 DEMO or REAL order record from a validated intent.
 * This helper does not contact the terminal or submit an order.
 */
export function createMt5OrderLifecycleRecord({
  accountRef, accountMode, clientOrderId, idempotencyKey, intent, createdAt
} = {}) {
  if (!["DEMO", "REAL"].includes(accountMode) || !validText(accountRef) ||
      !validText(clientOrderId) || clientOrderId.length > 128 ||
      !validText(idempotencyKey) || idempotencyKey.length > 200 ||
      !intent || intent.broker !== "MT5" || intent.accountMode !== accountMode ||
      intent.accountRef !== accountRef || intent.executionAuthorized !== false ||
      intent.orderType !== "MARKET" || intent.requiresBrokerRevalidation !== true ||
      !validText(intent.quoteAsOf) || !Number.isFinite(Date.parse(intent.quoteAsOf)) ||
      !finite(intent.spreadPoints) || intent.spreadPoints < 0 || !validText(intent.symbol) ||
      !["BUY", "SELL"].includes(intent.side) || !finite(intent.volume) ||
      intent.volume <= 0 || !finite(intent.stopLoss) || intent.stopLoss <= 0 ||
      !finite(intent.takeProfit) || intent.takeProfit <= 0 ||
      !finite(intent.requestedPrice) || intent.requestedPrice <= 0 ||
      !validText(createdAt) || !Number.isFinite(Date.parse(createdAt))) {
    throw new TypeError("A validated, non-executable MT5 market intent matching the account mode is required.");
  }
  assertMt5ModeActionAllowed(accountMode, "PREPARE");
  return Object.freeze({
    accountRef, accountMode, clientOrderId, idempotencyKey,
    broker: "MT5", symbol: intent.symbol, side: intent.side,
    orderType: "MARKET", requestedVolume: intent.volume, filledVolume: 0,
    averageFillPrice: null, stopLoss: intent.stopLoss, takeProfit: intent.takeProfit,
    status: "PREPARED", submissionAttempts: 0, createdAt,
    updatedAt: createdAt, brokerOrderId: null, brokerDealIds: Object.freeze([])
  });
}

/**
 * Shared DEMO/REAL state transitions are evidence-driven and remain non-executable.
 * A transport timeout becomes UNKNOWN;
 * UNKNOWN can only be resolved from an explicit broker reconciliation event.
 * No transition in this module submits, retries or modifies a broker order.
 */
export function applyMt5OrderLifecycleEvent(record, event) {
  assertRecord(record);
  if (record.accountMode === "REAL") {
    throw new Error("REAL MT5 order lifecycle is locked; only non-executable preparation is permitted.");
  }
  if (!event || !validText(event.type) || !validText(event.at) ||
      !Number.isFinite(Date.parse(event.at))) {
    throw new TypeError("A timestamped MT5 broker lifecycle event is required.");
  }
  if (event.accountMode !== record.accountMode ||
      event.accountRef !== record.accountRef ||
      event.clientOrderId !== record.clientOrderId) {
    throw new Error("MT5 lifecycle event account mode, account reference or client order ID mismatch.");
  }
  if (event.type.startsWith("BROKER_") &&
      !["BROKER", "BROKER_RECONCILIATION"].includes(event.source)) {
    throw new Error("MT5 broker lifecycle evidence must identify its trusted broker source.");
  }
  if (TERMINAL.has(record.status)) {
    if (event.type === "DUPLICATE_ACK" && event.clientOrderId === record.clientOrderId) return record;
    throw new Error("Terminal MT5 order states cannot be changed.");
  }

  assertEventTime(record, event);
  assertBrokerOrderIdentity(record, event);
  const next = { ...record, updatedAt: event.at };
  const reconciled = event.source === "BROKER_RECONCILIATION";
  if (record.status === "UNKNOWN" && !reconciled) {
    throw new Error("UNKNOWN MT5 orders must be reconciled before any state transition.");
  }

  switch (event.type) {
    case "SUBMISSION_STARTED":
      if (record.status !== "PREPARED" || record.submissionAttempts !== 0) {
        throw new Error("MT5 order submission may only be initiated once from PREPARED.");
      }
      next.status = "SUBMITTING";
      next.submissionAttempts = 1;
      break;
    case "TRANSPORT_TIMEOUT":
      if (record.status !== "SUBMITTING") throw new Error("Only a submitting MT5 order can become UNKNOWN.");
      next.status = "UNKNOWN";
      break;
    case "BROKER_ACCEPTED":
      if (!["SUBMITTING", "UNKNOWN", "ACCEPTED", "PARTIALLY_FILLED"].includes(record.status)) {
        throw new Error("Broker acceptance is not valid from this MT5 order state.");
      }
      if (record.status === "UNKNOWN" && !reconciled) throw new Error("Broker reconciliation is required.");
      if (!validText(event.brokerOrderId)) throw new TypeError("Broker order ID is required.");
      next.status = record.filledVolume > 0 ? "PARTIALLY_FILLED" : "ACCEPTED";
      next.brokerOrderId = event.brokerOrderId;
      break;
    case "BROKER_PARTIAL_FILL":
    case "BROKER_FILLED": {
      if (!["SUBMITTING", "UNKNOWN", "ACCEPTED", "PARTIALLY_FILLED"].includes(record.status)) {
        throw new Error("A fill is not valid from this MT5 order state.");
      }
      if (record.status === "UNKNOWN" && !reconciled) throw new Error("Broker reconciliation is required.");
      const filled = event.filledVolume;
      const average = event.averageFillPrice;
      if (!finite(filled) || filled <= record.filledVolume ||
          filled > record.requestedVolume || !finite(average) || average <= 0 ||
          !validText(event.brokerOrderId) || !validText(event.brokerDealId)) {
        throw new TypeError("MT5 fill volume, average price, broker order ID and deal ID are required.");
      }
      if (record.brokerDealIds.includes(event.brokerDealId)) {
        throw new Error("A broker deal ID cannot contribute fill volume more than once.");
      }
      if (event.type === "BROKER_FILLED" && filled !== record.requestedVolume) {
        throw new Error("FILLED requires the entire requested MT5 volume to be confirmed.");
      }
      if (event.type === "BROKER_PARTIAL_FILL" && filled >= record.requestedVolume) {
        throw new Error("A full-volume fill must use BROKER_FILLED.");
      }
      next.filledVolume = filled;
      next.averageFillPrice = average;
      next.brokerOrderId = event.brokerOrderId;
      next.brokerDealIds = [...record.brokerDealIds];
      if (validText(event.brokerDealId) && !next.brokerDealIds.includes(event.brokerDealId)) {
        next.brokerDealIds.push(event.brokerDealId);
      }
      next.brokerDealIds = Object.freeze(next.brokerDealIds);
      next.status = event.type === "BROKER_FILLED" ? "FILLED" : "PARTIALLY_FILLED";
      break;
    }
    case "BROKER_REJECTED":
      if (!["SUBMITTING", "UNKNOWN", "ACCEPTED"].includes(record.status)) {
        throw new Error("Broker rejection is not valid from this MT5 order state.");
      }
      if (record.status === "UNKNOWN" && !reconciled) throw new Error("Broker reconciliation is required.");
      if (record.filledVolume > 0) throw new Error("A partially filled order must be reconciled/cancelled, not marked rejected.");
      if (!validText(event.reason)) throw new TypeError("A broker rejection reason is required.");
      next.status = "REJECTED";
      next.rejectionReason = event.reason.slice(0, 500);
      break;
    case "BROKER_CANCELLED":
      if (!["SUBMITTING", "UNKNOWN", "ACCEPTED", "PARTIALLY_FILLED"].includes(record.status)) {
        throw new Error("Broker cancellation is not valid from this MT5 order state.");
      }
      if (record.status === "UNKNOWN" && !reconciled) throw new Error("Broker reconciliation is required.");
      next.status = "CANCELLED";
      next.cancelledRemainingVolume = record.requestedVolume - record.filledVolume;
      break;
    default:
      throw new TypeError("Unsupported MT5 order lifecycle event.");
  }
  return Object.freeze(next);
}

/** UNKNOWN, ACCEPTED and partial fills always reconcile; never blind-resubmit. */
export function getMt5OrderRecoveryAction(record) {
  assertRecord(record);
  if (record.accountMode === "REAL") return "REAL_LOCKED";
  if (record.status === "PREPARED" && record.submissionAttempts === 0) return "DEMO_EXECUTION_DISABLED";
  if (TERMINAL.has(record.status)) return "NO_ACTION";
  return "RECONCILE_BY_CLIENT_ORDER_ID";
}
