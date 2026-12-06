import test from "node:test";
import assert from "node:assert/strict";
import { validBrokerDayHistory } from "../services/mt5-bridge/multi-tenant-server.js";

function fixture() {
  const now = new Date();
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const iso = value => value.toISOString();
  const dayKey = iso(dayStart).slice(0, 10);
  const snapshotAt = iso(now);
  return {
    snapshot: {
      accountRef: "44444444-4444-4444-8444-444444444444",
      login: "12345678",
      server: "Broker-Demo",
      timestamp: snapshotAt,
      balance: 10000
    },
    history: {
      source: "MT5_ACCOUNT_HISTORY",
      accountRef: "44444444-4444-4444-8444-444444444444",
      accountMode: "DEMO",
      brokerLogin: "12345678",
      brokerServer: "Broker-Demo",
      dayKey,
      dayStartAt: iso(dayStart),
      historyFrom: iso(dayStart),
      historyThrough: snapshotAt,
      snapshotAt,
      brokerUtcOffsetSeconds: 0,
      currentBalance: 10000,
      declaredDealCount: 1,
      deals: [{
        ticket: "90001",
        dealType: 0,
        timeMsc: dayStart.getTime() + 1000,
        profit: 0,
        commission: 0,
        swap: 0,
        fee: 0
      }]
    }
  };
}

test("bridge accepts a complete owner-matched broker-day DEMO history envelope", () => {
  const { history, snapshot } = fixture();
  assert.equal(validBrokerDayHistory(history, snapshot), true);
  assert.equal(validBrokerDayHistory({
    ...history,
    snapshotAt: new Date(Date.parse(snapshot.timestamp) - 1000).toISOString(),
    historyThrough: new Date(Date.parse(snapshot.timestamp) - 1000).toISOString()
  }, snapshot), false);
});

test("bridge rejects truncated, duplicated, stale and identity-mismatched broker-day history", () => {
  const base = fixture();
  assert.equal(validBrokerDayHistory({ ...base.history, declaredDealCount: 2 }, base.snapshot), false);
  assert.equal(validBrokerDayHistory({
    ...base.history, deals: [base.history.deals[0], base.history.deals[0]], declaredDealCount: 2
  }, base.snapshot), false);
  assert.equal(validBrokerDayHistory({
    ...base.history, brokerLogin: "87654321"
  }, base.snapshot), false);
  assert.equal(validBrokerDayHistory({
    ...base.history, snapshotAt: "2000-01-01T00:00:00.000Z",
    historyThrough: "2000-01-01T00:00:00.000Z"
  }, base.snapshot), false);
});
