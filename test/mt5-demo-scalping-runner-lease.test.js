import test from "node:test";
import assert from "node:assert/strict";
import { createMt5DemoScalpingRunnerLeaseRepository } from "../lib/mt5-demo-scalping-runner-lease.js";

const userId = "550e8400-e29b-41d4-a716-446655440000";
const accountRef = "550e8400-e29b-41d4-a716-446655440001";
const scope = { userId, broker: "MT5", accountMode: "DEMO", accountRef };
const token = "550e8400-e29b-41d4-a716-446655440002";
const expiresAt = "2026-12-04T16:00:15.000Z";
const now = Date.parse("2026-12-04T16:00:00.000Z");

test("acquires an owner-bound DEMO lease and renews/releases only with its fencing token", async () => {
  const calls = [];
  const db = { rpc: async (name, args) => {
    calls.push({ name, args });
    if (name === "mt5_acquire_demo_scalping_runner_lease") {
      return { data: [{ acquired: true, lease_token: token, expires_at: expiresAt }], error: null };
    }
    if (name === "mt5_renew_demo_scalping_runner_lease") {
      return { data: [{ renewed: true, expires_at: "2026-12-04T16:00:30.000Z" }], error: null };
    }
    return { data: true, error: null };
  } };
  const repo = createMt5DemoScalpingRunnerLeaseRepository({
    db, uuid: () => token, now: () => now
  });
  const lease = await repo.acquire(scope);
  assert.equal(lease.accountRef, accountRef);
  assert.equal(lease.userId, userId);
  assert.equal(lease.leaseToken, token);
  assert.equal(lease.expiresAt, expiresAt);
  assert.equal(await lease.renew(), true);
  assert.equal(lease.expiresAt, "2026-12-04T16:00:30.000Z");
  assert.equal(await lease.release(), true);
  assert.equal(await lease.release(), false);
  assert.deepEqual(calls.map(call => call.name), [
    "mt5_acquire_demo_scalping_runner_lease",
    "mt5_renew_demo_scalping_runner_lease",
    "mt5_release_demo_scalping_runner_lease"
  ]);
  assert.equal(calls[0].args.p_user_id, userId);
  assert.equal(calls[0].args.p_account_ref, accountRef);
  assert.equal(calls[0].args.p_lease_token, token);
});

test("returns no lease when another worker already owns the account lease", async () => {
  const repo = createMt5DemoScalpingRunnerLeaseRepository({
    db: { rpc: async () => ({ data: [{ acquired: false, lease_token: null, expires_at: null }], error: null }) },
    uuid: () => token, now: () => now
  });
  assert.equal(await repo.acquire(scope), null);
});

test("rejects REAL, cross-owner and malformed scopes before database access", async () => {
  let calls = 0;
  const repo = createMt5DemoScalpingRunnerLeaseRepository({
    db: { rpc: async () => { calls++; return { data: [], error: null }; } },
    uuid: () => token, now: () => now
  });
  await assert.rejects(() => repo.acquire({ ...scope, accountMode: "REAL" }), /owner-bound MT5 DEMO/);
  await assert.rejects(() => repo.acquire({ ...scope, userId: "not-a-uuid" }), /owner-bound MT5 DEMO/);
  await assert.rejects(() => repo.acquire({ ...scope, broker: "DERIV" }), /owner-bound MT5 DEMO/);
  assert.equal(calls, 0);
});

test("rejects invalid lease durations and malformed database lease responses", async () => {
  const repo = createMt5DemoScalpingRunnerLeaseRepository({
    db: { rpc: async () => ({ data: [{ acquired: true, lease_token: token, expires_at: "invalid" }], error: null }) },
    uuid: () => token, now: () => now
  });
  await assert.rejects(() => repo.acquire(scope, { leaseSeconds: 4 }), /between 5 and 30/);
  await assert.rejects(() => repo.acquire(scope), /ACQUIRE_IDENTITY_MISMATCH/);
});

test("lost or expired leases cannot be renewed or silently treated as held", async () => {
  const repo = createMt5DemoScalpingRunnerLeaseRepository({
    db: { rpc: async () => ({
      data: [{ acquired: true, lease_token: token, expires_at: expiresAt }], error: null
    }) },
    uuid: () => token, now: () => now
  });
  const lease = await repo.acquire(scope);
  assert.equal(await lease.renew(), false);
  assert.equal(lease.expiresAt, expiresAt);
});
