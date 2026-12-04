import test from "node:test";
import assert from "node:assert/strict";
import { runMt5DemoScalpingRunnerCycle } from "../lib/mt5-demo-scalping-runner.js";

const scope = {
  userId: "550e8400-e29b-41d4-a716-446655440000",
  accountRef: "550e8400-e29b-41d4-a716-446655440001",
  broker: "MT5",
  accountMode: "DEMO"
};
const lease = (overrides = {}) => ({
  userId: scope.userId,
  accountRef: scope.accountRef,
  leaseToken: "550e8400-e29b-41d4-a716-446655440002",
  renew: async () => true,
  release: async () => true,
  ...overrides
});

test("runs one owner-bound cycle under lease and always releases it", async () => {
  const calls = [];
  const result = await runMt5DemoScalpingRunnerCycle({
    scope, symbol: "XAUUSD",
    leaseRepository: { acquire: async s => { calls.push(["acquire", s]); return lease(); } },
    evaluate: async args => { calls.push(["evaluate", args.scope]); return { status: "WAIT", executionAuthorized: false }; }
  });
  assert.equal(result.status, "EVALUATED");
  assert.equal(result.decision.status, "WAIT");
  assert.equal(result.executionAuthorized, false);
  assert.deepEqual(calls.map(x => x[0]), ["acquire", "evaluate"]);
});

test("skips a cycle when another runner owns the account", async () => {
  let evaluated = false;
  const result = await runMt5DemoScalpingRunnerCycle({
    scope,
    leaseRepository: { acquire: async () => null },
    evaluate: async () => { evaluated = true; }
  });
  assert.equal(result.status, "SKIPPED");
  assert.equal(result.reason, "ACCOUNT_RUNNER_LEASE_HELD");
  assert.equal(evaluated, false);
});

test("does not expose an order intent if the lease expires during evaluation", async () => {
  let released = false;
  const result = await runMt5DemoScalpingRunnerCycle({
    scope,
    leaseRepository: { acquire: async () => lease({
      renew: async () => false,
      release: async () => { released = true; return true; }
    }) },
    evaluate: async () => ({ status: "ORDER_INTENT_READY_FOR_EXECUTOR", executionAuthorized: false })
  });
  assert.equal(result.status, "ABORTED");
  assert.equal(result.reason, "ACCOUNT_RUNNER_LEASE_LOST");
  assert.equal(released, true);
});

test("rejects wrong-owner lease and releases it without evaluating", async () => {
  let evaluated = false;
  let released = false;
  await assert.rejects(() => runMt5DemoScalpingRunnerCycle({
    scope,
    leaseRepository: { acquire: async () => lease({
      userId: "550e8400-e29b-41d4-a716-446655440099",
      release: async () => { released = true; return true; }
    }) },
    evaluate: async () => { evaluated = true; }
  }), /lease identity/);
  assert.equal(evaluated, false);
  assert.equal(released, true);
});

test("releases lease if the strategy evaluator throws", async () => {
  let released = false;
  await assert.rejects(() => runMt5DemoScalpingRunnerCycle({
    scope,
    leaseRepository: { acquire: async () => lease({
      release: async () => { released = true; return true; }
    }) },
    evaluate: async () => { throw new Error("snapshot unavailable"); }
  }), /snapshot unavailable/);
  assert.equal(released, true);
});
