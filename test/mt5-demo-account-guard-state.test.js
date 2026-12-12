import test from "node:test";
import assert from "node:assert/strict";
import { createMt5DemoAccountGuardStateRepository } from "../lib/mt5-demo-account-guard-state.js";

const userId = "550e8400-e29b-41d4-a716-446655440000";
const accountRef = "550e8400-e29b-41d4-a716-446655440001";
const scope = { broker: "MT5", accountMode: "DEMO", accountRef };
const now = Date.parse("2026-12-03T12:00:00.000Z");
const baseline = {
  source: "MT5_ACCOUNT_HISTORY", historyComplete: true,
  dayStartAt: "2026-12-03T00:00:00.000Z", dayStartBalance: 10000,
  historyFrom: "2026-12-02T23:55:00.000Z",
  historyThrough: "2026-12-03T12:00:00.000Z",
  evidenceSha256: "a".repeat(64)
};
const snapshot = {
  asOf: "2026-12-03T11:59:58.000Z",
  botFloatingProfitUsd: 18,
  evidenceSha256: "b".repeat(64)
};
const row = {
  user_id: userId, account_ref: accountRef, day_key: "2026-12-03",
  broker_login: "123456", broker_server: "Broker-Demo",
  day_start_balance: "10000", peak_bot_floating_profit_usd: "18",
  baseline_evidence_sha256: baseline.evidenceSha256,
  last_snapshot_at: snapshot.asOf,
  last_snapshot_evidence_sha256: snapshot.evidenceSha256
};

test("persists only verified broker-history baseline and fresh matching DEMO snapshot", async () => {
  let call;
  const repo = createMt5DemoAccountGuardStateRepository({
    db: { rpc: async (name, args) => { call = { name, args }; return { data: [row], error: null }; } },
    now: () => now
  });
  const result = await repo.recordVerifiedSnapshot({
    userId, scope, dayKey: "2026-12-03", brokerLogin: "123456",
    brokerServer: "Broker-Demo", baseline, snapshot
  });
  assert.equal(call.name, "mt5_update_demo_account_guard_state");
  assert.equal(call.args.p_account_ref, accountRef);
  assert.equal(call.args.p_baseline_history_complete, true);
  assert.equal(result.dayStartBalance, 10000);
  assert.equal(result.peakBotFloatingProfitUsd, 18);
  assert.equal(result.expectedDayKey, "2026-12-03");
});

test("rejects current balance masquerading as a verified day-start baseline", async () => {
  const repo = createMt5DemoAccountGuardStateRepository({
    db: { rpc: async () => { throw new Error("must not call DB"); } },
    now: () => now
  });
  await assert.rejects(() => repo.recordVerifiedSnapshot({
    userId, scope, dayKey: "2026-12-03", brokerLogin: "123456",
    brokerServer: "Broker-Demo",
    baseline: { ...baseline, source: "CURRENT_BALANCE" }, snapshot
  }), /broker account-history proof/);
});

test("rejects incomplete history, stale/future snapshots and non-DEMO identities", async () => {
  const repo = createMt5DemoAccountGuardStateRepository({
    db: { rpc: async () => ({ data: [row], error: null }) }, now: () => now
  });
  const input = {
    userId, scope, dayKey: "2026-12-03", brokerLogin: "123456",
    brokerServer: "Broker-Demo", baseline, snapshot
  };
  await assert.rejects(() => repo.recordVerifiedSnapshot({
    ...input, baseline: { ...baseline, historyComplete: false }
  }), /broker account-history proof/);
  await assert.rejects(() => repo.recordVerifiedSnapshot({
    ...input, snapshot: { ...snapshot, asOf: "2026-12-03T11:59:00.000Z" }
  }), /stale or future-dated/);
  await assert.rejects(() => repo.recordVerifiedSnapshot({
    ...input, baseline: { ...baseline, historyThrough: "2026-12-03T12:00:05.000Z" },
    snapshot: { ...snapshot, asOf: "2026-12-03T12:00:02.000Z" }
  }), /stale or future-dated/);
  await assert.rejects(() => repo.recordVerifiedSnapshot({
    ...input, scope: { ...scope, accountMode: "REAL" }
  }), /DEMO account identity/);
});

test("rejects database state that does not match the submitted owner and evidence", async () => {
  const repo = createMt5DemoAccountGuardStateRepository({
    db: { rpc: async () => ({ data: [{ ...row, account_ref: userId }], error: null }) },
    now: () => now
  });
  await assert.rejects(() => repo.recordVerifiedSnapshot({
    userId, scope, dayKey: "2026-12-03", brokerLogin: "123456",
    brokerServer: "Broker-Demo", baseline, snapshot
  }), /RETURNED_IDENTITY_MISMATCH/);
});

test("does not call the database when a snapshot has no evidence digest", async () => {
  let called = false;
  const repo = createMt5DemoAccountGuardStateRepository({
    db: { rpc: async () => { called = true; return { data: [row], error: null }; } },
    now: () => now
  });
  await assert.rejects(() => repo.recordVerifiedSnapshot({
    userId, scope, dayKey: "2026-12-03", brokerLogin: "123456",
    brokerServer: "Broker-Demo", baseline,
    snapshot: { ...snapshot, evidenceSha256: "" }
  }), /timestamped, hashed MT5 DEMO/);
  assert.equal(called, false);
});
