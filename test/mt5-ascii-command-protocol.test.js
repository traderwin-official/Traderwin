import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeMt5AckRecord, decodeMt5CommandRecord,
  encodeMt5CommandRecord, encodeMt5EmptyQueueRecord
} from "../services/mt5-bridge/ascii-command-protocol.js";

const accountRef = "44444444-4444-4444-8444-444444444444";
const commandId = "55555555-5555-4555-8555-555555555555";
const eventId = "66666666-6666-4666-8666-666666666666";
const nowMs = 1_800_000_000_000;
const command = {
  id: commandId, accountRef, accountMode: "DEMO",
  commandType: "START_BOT", idempotencyKey: "start-bot.command.001",
  expiresAt: new Date(nowMs + 30_000).toISOString()
};

test("MT5 command record encodes and decodes exact seven-field DEMO controls", () => {
  const line = encodeMt5CommandRecord(command, { nowMs });
  assert.equal(line, `YTMT5CMD1|${commandId}|${accountRef}|DEMO|START_BOT|start-bot.command.001|1800000030\n`);
  assert.deepEqual(decodeMt5CommandRecord(line, { expectedAccountRef: accountRef, nowMs }), {
    ...command,
    expiresAt: new Date(nowMs + 30_000).toISOString()
  });
});

test("MT5 command record rejects malformed, extra, cross-account, non-DEMO and expired records", () => {
  const good = encodeMt5CommandRecord(command, { nowMs }).trimEnd();
  const bad = [
    good + "|extra",
    good.replace("|DEMO|", "|REAL|"),
    good.replace(accountRef, "77777777-7777-4777-8777-777777777777"),
    good.replace("|START_BOT|", "|PLACE_MARKET_ORDER|"),
    good.replace("|start-bot.command.001|", "|bad;key|"),
    good.replace("|1800000030", "|1800000000"),
    good.replace("|1800000030", "|1800000061"),
    good + "\r",
    good.replace("|1800000030", "|1e9"),
    good + "\n" + good
  ];
  for (const line of bad) {
    assert.throws(() => decodeMt5CommandRecord(line, { expectedAccountRef: accountRef, nowMs }));
  }
});

test("MT5 command record encoder rejects REAL and unsupported order commands", () => {
  assert.throws(() => encodeMt5CommandRecord({ ...command, accountMode: "REAL" }, { nowMs }));
  assert.throws(() => encodeMt5CommandRecord({ ...command, commandType: "PLACE_MARKET_ORDER" }, { nowMs }));
  assert.throws(() => encodeMt5CommandRecord({ ...command, expiresAt: new Date(nowMs + 60_001).toISOString() }, { nowMs }));
});

test("MT5 wire idempotency grammar matches the durable command store", () => {
  const colonKey = "execution:command:0001";
  const line = encodeMt5CommandRecord({ ...command, idempotencyKey: colonKey }, { nowMs });
  assert.ok(line.includes("|" + colonKey + "|"));
  assert.equal(
    decodeMt5CommandRecord(line, { expectedAccountRef: accountRef, nowMs }).idempotencyKey,
    colonKey
  );
  assert.throws(() => encodeMt5CommandRecord({ ...command, idempotencyKey: "short" }, { nowMs }));
  assert.throws(() => encodeMt5CommandRecord({ ...command, idempotencyKey: "execution~command~0001" }, { nowMs }));
});

test("MT5 empty queue record is explicit and account-bound", () => {
  assert.equal(encodeMt5EmptyQueueRecord(accountRef), `YTMT5EMPTY1|${accountRef}|DEMO\n`);
  assert.throws(() => encodeMt5EmptyQueueRecord("not-a-uuid"));
});

test("MT5 acknowledgements enforce confirmed bot state only for APPLIED", () => {
  assert.deepEqual(decodeMt5AckRecord(`YTMT5ACK1|${eventId}|APPLIED|CONFIRMED|STOPPED|1\n`), {
    eventId, outcome: "APPLIED",
    evidence: { terminalStatus: "CONFIRMED", botState: "STOPPED", pendingOrdersCancelled: true }
  });
  assert.deepEqual(decodeMt5AckRecord(`YTMT5ACK1|${eventId}|RECEIVED|UNCONFIRMED|UNKNOWN|0\n`), {
    eventId, outcome: "RECEIVED",
    evidence: { terminalStatus: "UNCONFIRMED", botState: "UNKNOWN", pendingOrdersCancelled: false }
  });
  for (const line of [
    `YTMT5ACK1|${eventId}|APPLIED|UNCONFIRMED|STOPPED|1`,
    `YTMT5ACK1|${eventId}|APPLIED|CONFIRMED|UNKNOWN|1`,
    `YTMT5ACK1|${eventId}|REJECTED|CONFIRMED|STOPPED|0`,
    `YTMT5ACK1|${eventId}|RECEIVED|UNCONFIRMED|RUNNING|0`,
    `YTMT5ACK1|${eventId}|APPLIED|CONFIRMED|STOPPED|1|extra`,
    `YTMT5ACK1|${eventId}|APPLIED|CONFIRMED|STOPPED|1\r`
  ]) assert.throws(() => decodeMt5AckRecord(line));
});

test("MT5 text protocol rejects oversized and non-ASCII records", () => {
  assert.throws(() => decodeMt5CommandRecord("x".repeat(513), { expectedAccountRef: accountRef, nowMs }));
  assert.throws(() => decodeMt5AckRecord(`YTMT5ACK1|${eventId}|APPLIED|CONFIRMED|RUNNINGé`));
});

test("MT5 STOP acknowledgement cannot claim APPLIED without an explicit empty pending-order confirmation",()=>{
  for(const line of [
    `YTMT5ACK1|${eventId}|APPLIED|CONFIRMED|STOPPED|0\n`,
    `YTMT5ACK1|${eventId}|APPLIED|CONFIRMED|RUNNING|1\n`,
    `YTMT5ACK1|${eventId}|APPLIED|CONFIRMED|STOPPED|true\n`
  ]) assert.throws(()=>decodeMt5AckRecord(line));
});
