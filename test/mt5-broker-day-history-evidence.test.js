import test from "node:test";
import assert from "node:assert/strict";
import { buildMt5BrokerDayHistoryEvidence } from "../lib/mt5-broker-day-history-evidence.js";

const identity = {
  accountRef: "550e8400-e29b-41d4-a716-446655440001",
  accountMode: "DEMO", brokerLogin: "123456", brokerServer: "Broker-Demo",
  dayKey: "2026-12-03",
  brokerUtcOffsetSeconds: 7200,
  dayStartAt: "2026-12-03T00:00:00+02:00",
  historyFrom: "2026-12-02T23:55:00+02:00",
  historyThrough: "2026-12-03T12:00:00+02:00",
  snapshotAt: "2026-12-03T11:59:59+02:00",
  currentBalance: 10042.5
};
const deals = [
  { ticket: "100", dealType: 0, timeMsc: Date.parse("2026-12-03T06:00:00Z"), profit: 50, commission: -2, swap: 0, fee: -0.5 },
  { ticket: "101", dealType: 4, timeMsc: Date.parse("2026-12-03T07:00:00Z"), profit: -5, commission: 0, swap: 0, fee: 0 }
];

test("derives day-start balance from every validated balance-affecting deal", () => {
  const result = buildMt5BrokerDayHistoryEvidence({
    ...identity, deals, declaredDealCount: 2
  });
  assert.equal(result.historyComplete, true);
  assert.equal(result.dayStartBalance, 10000);
  assert.equal(result.dealCount, 2);
  assert.match(result.evidenceSha256, /^[a-f0-9]{64}$/);
});

test("canonical digest is independent of incoming deal order", () => {
  const a = buildMt5BrokerDayHistoryEvidence({ ...identity, deals, declaredDealCount: 2 });
  const b = buildMt5BrokerDayHistoryEvidence({ ...identity, deals: [...deals].reverse(), declaredDealCount: 2 });
  assert.equal(a.evidenceSha256, b.evidenceSha256);
});

test("rejects missing, truncated, duplicate and over-limit history", () => {
  assert.throws(() => buildMt5BrokerDayHistoryEvidence({ ...identity, deals, declaredDealCount: 3 }), /incomplete/);
  assert.throws(() => buildMt5BrokerDayHistoryEvidence({ ...identity, deals: [deals[0], deals[0]], declaredDealCount: 2 }), /duplicate/);
  assert.throws(() => buildMt5BrokerDayHistoryEvidence({ ...identity, deals, declaredDealCount: 2, maxDeals: 1 }), /safety bound/);
});

test("accepts a zero current balance when complete broker history proves a positive day-start baseline", () => {
  const result = buildMt5BrokerDayHistoryEvidence({
    ...identity,
    currentBalance: 0,
    deals: [{
      ticket: "102", dealType: 4,
      timeMsc: Date.parse("2026-12-03T08:00:00Z"),
      profit: -10000, commission: 0, swap: 0, fee: 0
    }],
    declaredDealCount: 1
  });
  assert.equal(result.dayStartBalance, 10000);
  assert.equal(result.netBalanceChange, -10000);
});

test("rejects unknown deal types and deals outside the broker-day interval", () => {
  assert.throws(() => buildMt5BrokerDayHistoryEvidence({
    ...identity, deals: [{ ...deals[0], dealType: 99 }], declaredDealCount: 1
  }), /unsupported deal/);
  assert.throws(() => buildMt5BrokerDayHistoryEvidence({
    ...identity, deals: [{ ...deals[0], timeMsc: Date.parse("2026-12-02T20:00:00Z") }], declaredDealCount: 1
  }), /out-of-range/);
});

test("rejects impossible broker day keys and deals outside the selected history envelope", () => {
  assert.throws(() => buildMt5BrokerDayHistoryEvidence({
    ...identity, dayKey: "2026-02-30", deals, declaredDealCount: 2
  }), /DEMO account identity/);
  assert.throws(() => buildMt5BrokerDayHistoryEvidence({
    ...identity,
    deals: [{ ...deals[0], timeMsc: Date.parse("2026-12-02T21:50:00Z") }],
    declaredDealCount: 1
  }), /out-of-range/);
});

test("does not subtract pre-midnight lookback deals from the broker-day opening balance", () => {
  assert.throws(() => buildMt5BrokerDayHistoryEvidence({
    ...identity,
    deals: [{ ...deals[0], timeMsc: Date.parse("2026-12-02T21:59:59Z") }],
    declaredDealCount: 1
  }), /out-of-range/);
});

test("accepts broker midnight when its UTC instant falls on the previous UTC date", () => {
  const result = buildMt5BrokerDayHistoryEvidence({ ...identity, deals, declaredDealCount: 2 });
  assert.equal(result.dayStartBalance, 10000);
});

test("rejects a missing or incorrect broker UTC offset", () => {
  assert.throws(() => buildMt5BrokerDayHistoryEvidence({
    ...identity, brokerUtcOffsetSeconds: undefined, deals, declaredDealCount: 2
  }), /interval/);
  assert.throws(() => buildMt5BrokerDayHistoryEvidence({
    ...identity, brokerUtcOffsetSeconds: 0, deals, declaredDealCount: 2
  }), /interval/);
});

test("requires the day-start timestamp to be broker midnight for the declared broker day key", () => {
  assert.throws(() => buildMt5BrokerDayHistoryEvidence({
    ...identity, dayStartAt: "2026-12-02T23:00:00+02:00", deals, declaredDealCount: 2
  }), /interval/);
});

test("rejects REAL accounts, invalid interval and non-finite financial evidence", () => {
  assert.throws(() => buildMt5BrokerDayHistoryEvidence({
    ...identity, accountMode: "REAL", deals, declaredDealCount: 2
  }), /DEMO account/);
  assert.throws(() => buildMt5BrokerDayHistoryEvidence({
    ...identity, historyThrough: "2026-12-03T10:00:00+02:00", deals, declaredDealCount: 2
  }), /interval/);
  assert.throws(() => buildMt5BrokerDayHistoryEvidence({
    ...identity, deals: [{ ...deals[0], fee: Number.NaN }], declaredDealCount: 1
  }), /unsupported deal/);
});
