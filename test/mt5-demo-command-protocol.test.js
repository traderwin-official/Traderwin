import test from "node:test";
import assert from "node:assert/strict";
import {
  validateMt5DemoCommand,
  validateMt5DemoAcknowledgement
} from "../lib/mt5-demo-command-protocol.js";

const accountRef = "550e8400-e29b-41d4-a716-446655440001";
const commandId = "550e8400-e29b-41d4-a716-446655440002";
const nowMs = Date.parse("2026-12-05T12:00:00.000Z");
const base = {
  protocolVersion: 1,
  commandId,
  accountRef,
  accountMode: "DEMO",
  commandType: "PLACE_MARKET_ORDER",
  idempotencyKey: "mt5-demo-request-00000001",
  expiresAt: "2026-12-05T12:00:30.000Z",
  payload: {
    symbol: "XAUUSD",
    side: "BUY",
    volume: 0.01,
    expectedPrice: 4205,
    stopLoss: 4200,
    takeProfit: 4210,
    magicNumber: 62026001
  }
};

test("accepts a complete, short-lived, owner-scoped DEMO market command", () => {
  const result = validateMt5DemoCommand(base, { accountRef, nowMs });
  assert.equal(result.commandType, "PLACE_MARKET_ORDER");
  assert.equal(result.accountMode, "DEMO");
  assert.equal(result.payload.magicNumber, 62026001);
});

for (const [name, mutate] of [
  ["wrong account", c => { c.accountRef = "550e8400-e29b-41d4-a716-446655440099"; }],
  ["REAL mode", c => { c.accountMode = "REAL"; }],
  ["unknown protocol", c => { c.protocolVersion = 2; }],
  ["unknown command", c => { c.commandType = "EXECUTE_ARBITRARY"; }],
  ["expired command", c => { c.expiresAt = "2026-12-05T11:59:59.000Z"; }],
  ["excessive lifetime", c => { c.expiresAt = "2026-12-05T12:02:00.000Z"; }],
  ["malformed idempotency key", c => { c.idempotencyKey = "short"; }],
  ["unexpected envelope property", c => { c.admin = true; }],
  ["unsafe volume", c => { c.payload.volume = 1000; }],
  ["invalid side", c => { c.payload.side = "SHORT"; }],
  ["missing stop loss", c => { delete c.payload.stopLoss; }],
  ["BUY stop geometry", c => { c.payload.stopLoss = 4206; }],
  ["BUY target geometry", c => { c.payload.takeProfit = 4204; }],
  ["missing expected price", c => { delete c.payload.expectedPrice; }],
  ["non-positive expected price", c => { c.payload.expectedPrice = 0; }],
  ["unexpected payload property", c => { c.payload.comment = "bypass"; }]
]) {
  test("rejects " + name, () => {
    const command = structuredClone(base);
    mutate(command);
    assert.throws(() => validateMt5DemoCommand(command, { accountRef, nowMs }), /MT5_PROTOCOL_INVALID/);
  });
}

test("accepts correctly ordered SELL protection geometry", () => {
  const command = structuredClone(base);
  command.payload.side = "SELL";
  command.payload.expectedPrice = 4205;
  command.payload.stopLoss = 4210;
  command.payload.takeProfit = 4200;
  assert.equal(validateMt5DemoCommand(command, { accountRef, nowMs }).payload.side, "SELL");
});

test("validates broker acknowledgements but does not treat APPLIED as a fill", () => {
  const command = validateMt5DemoCommand(base, { accountRef, nowMs });
  const ack = {
    protocolVersion: 1,
    commandId,
    accountRef,
    accountMode: "DEMO",
    eventId: "terminal-event-00000001",
    outcome: "APPLIED",
    occurredAt: "2026-12-05T12:00:02.000Z",
    brokerEvidence: { orderTicket: "700001", dealTicket: "700002", positionIdentifier: "700003", symbol: "XAUUSD", side: "BUY", volume: 0.01, fillPrice: 4205.1, magicNumber: 62026001 }
  };
  const result = validateMt5DemoAcknowledgement(ack, { command, nowMs: nowMs + 3_000 });
  assert.equal(result.outcome, "APPLIED");
  assert.equal(result.brokerEvidence.positionIdentifier, "700003");
  assert.throws(() => validateMt5DemoAcknowledgement({ ...ack, brokerEvidence: { accepted: true } }, { command, nowMs: nowMs + 3_000 }), /PLACE_EVIDENCE_KEYS/);
  assert.throws(() => validateMt5DemoAcknowledgement({ ...ack, brokerEvidence: { ...ack.brokerEvidence, volume: 0.02 } }, { command, nowMs: nowMs + 3_000 }), /PLACE_EVIDENCE_VOLUME/);
});

test("rejects acknowledgements with wrong command, outcome or stale timestamp", () => {
  const command = validateMt5DemoCommand(base, { accountRef, nowMs });
  const ack = {
    protocolVersion: 1, commandId, accountRef, accountMode: "DEMO",
    eventId: "terminal-event-00000001", outcome: "APPLIED",
    occurredAt: "2026-12-05T12:00:02.000Z", brokerEvidence: {}
  };
  assert.throws(() => validateMt5DemoAcknowledgement({ ...ack, commandId: "550e8400-e29b-41d4-a716-446655440099" }, { command, nowMs }), /ACK_SCOPE/);
  assert.throws(() => validateMt5DemoAcknowledgement({ ...ack, outcome: "FILLED" }, { command, nowMs }), /ACK_OUTCOME/);
  assert.throws(() => validateMt5DemoAcknowledgement({ ...ack, occurredAt: "2026-12-05T11:00:00.000Z" }, { command, nowMs }), /ACK_TIME/);
});


test("requires exact broker evidence for CLOSE_POSITION", () => {
  const command = validateMt5DemoCommand({
    ...base, commandType: "CLOSE_POSITION",
    payload: { positionTicket: "710001", positionIdentifier: "710002", volume: 0.01, magicNumber: 62026001 }
  }, { accountRef, nowMs });
  const ack = {
    protocolVersion: 1, commandId, accountRef, accountMode: "DEMO",
    eventId: "terminal-close-event-01", outcome: "APPLIED",
    occurredAt: "2026-12-05T12:00:02.000Z",
    brokerEvidence: { positionTicket: "710001", positionIdentifier: "710002", dealTicket: "710003", closedVolume: 0.01, closePrice: 4204.8, magicNumber: 62026001 }
  };
  assert.equal(validateMt5DemoAcknowledgement(ack, { command, nowMs: nowMs + 3_000 }).outcome, "APPLIED");
  assert.throws(() => validateMt5DemoAcknowledgement({ ...ack, brokerEvidence: { ...ack.brokerEvidence, positionTicket: "710099" } }, { command, nowMs: nowMs + 3_000 }), /CLOSE_EVIDENCE_IDENTITY/);
});

test("requires broker cancellation evidence for CANCEL_ORDER", () => {
  const command = validateMt5DemoCommand({
    ...base, commandType: "CANCEL_ORDER",
    payload: { orderTicket: "720001", magicNumber: 62026001 }
  }, { accountRef, nowMs });
  const ack = {
    protocolVersion: 1, commandId, accountRef, accountMode: "DEMO",
    eventId: "terminal-cancel-event-01", outcome: "APPLIED",
    occurredAt: "2026-12-05T12:00:02.000Z",
    brokerEvidence: { orderTicket: "720001", magicNumber: 62026001, cancelled: true }
  };
  assert.equal(validateMt5DemoAcknowledgement(ack, { command, nowMs: nowMs + 3_000 }).outcome, "APPLIED");
  assert.throws(() => validateMt5DemoAcknowledgement({ ...ack, brokerEvidence: { ...ack.brokerEvidence, cancelled: false } }, { command, nowMs: nowMs + 3_000 }), /CANCEL_EVIDENCE_STATE/);
});

test("requires broker-confirmed protection levels for MODIFY_PROTECTION", () => {
  const command = validateMt5DemoCommand({
    ...base, commandType: "MODIFY_PROTECTION",
    payload: { positionTicket: "730001", positionIdentifier: "730002", stopLoss: 4200, takeProfit: 4210, magicNumber: 62026001 }
  }, { accountRef, nowMs });
  const ack = {
    protocolVersion: 1, commandId, accountRef, accountMode: "DEMO",
    eventId: "terminal-protection-event-01", outcome: "APPLIED",
    occurredAt: "2026-12-05T12:00:02.000Z",
    brokerEvidence: { positionTicket: "730001", positionIdentifier: "730002", stopLoss: 4200, takeProfit: 4210, magicNumber: 62026001 }
  };
  assert.equal(validateMt5DemoAcknowledgement(ack, { command, nowMs: nowMs + 3_000 }).outcome, "APPLIED");
  assert.throws(() => validateMt5DemoAcknowledgement({ ...ack, brokerEvidence: { ...ack.brokerEvidence, stopLoss: 4199 } }, { command, nowMs: nowMs + 3_000 }), /PROTECTION_EVIDENCE_STATE/);
});
