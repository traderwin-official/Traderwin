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

test("fails closed when lease release fails after a successful decision", async () => {
  await assert.rejects(() => runMt5DemoScalpingRunnerCycle({
    scope,
    leaseRepository: { acquire: async () => lease({
      release: async () => { throw new Error("lease release unavailable"); }
    }) },
    evaluate: async () => ({ status: "WAIT", executionAuthorized: false })
  }), /lease release unavailable/);
});

test("preserves both evaluator and lease-release failures", async () => {
  await assert.rejects(() => runMt5DemoScalpingRunnerCycle({
    scope,
    leaseRepository: { acquire: async () => lease({
      release: async () => { throw new Error("release failure"); }
    }) },
    evaluate: async () => { throw new Error("evaluation failure"); }
  }), error => {
    assert.ok(error instanceof AggregateError);
    assert.match(error.message, /cycle and lease release both failed/);
    assert.equal(error.errors.length, 2);
    assert.match(error.errors[0].message, /evaluation failure/);
    assert.match(error.errors[1].message, /release failure/);
    return true;
  });
});

test("does not return the private fencing token after releasing the lease", async () => {
  const result = await runMt5DemoScalpingRunnerCycle({
    scope,
    leaseRepository: { acquire: async () => lease() },
    evaluate: async () => ({ status: "WAIT", executionAuthorized: false })
  });
  assert.equal(Object.hasOwn(result, "leaseToken"), false);
});


test("fails closed when lease release is not confirmed", async () => {
  await assert.rejects(() => runMt5DemoScalpingRunnerCycle({
    scope,
    leaseRepository: { acquire: async () => lease({ release: async () => false }) },
    evaluate: async () => ({ status: "ORDER_INTENT_READY_FOR_EXECUTOR", executionAuthorized: false })
  }), /LEASE_RELEASE_NOT_CONFIRMED/);
});


test("trusted executor runs only for actionable DEMO decisions while the account lease is held", async () => {
  const calls = [];
  let renewals = 0;
  const result = await runMt5DemoScalpingRunnerCycle({
    scope, symbol: "XAUUSD.a",
    leaseRepository: { acquire: async () => lease({
      renew: async () => { renewals++; return true; },
      release: async () => { calls.push("release"); return true; }
    }) },
    evaluate: async () => ({
      status: "ORDER_INTENT_READY_FOR_EXECUTOR",
      executionAuthorized: false,
      intent: { broker: "MT5", accountMode: "DEMO", accountRef: scope.accountRef }
    }),
    executeDecision: async ({ decision, scope: receivedScope, leaseToken, renewLease }) => {
      calls.push("execute");
      assert.equal(decision.status, "ORDER_INTENT_READY_FOR_EXECUTOR");
      assert.equal(receivedScope.accountRef, scope.accountRef);
      assert.equal(leaseToken, "550e8400-e29b-41d4-a716-446655440002");
      assert.equal(await renewLease(), true);
      return { ledgerState: "SUBMITTED", reconciled: false };
    }
  });
  assert.equal(result.status, "EVALUATED");
  assert.equal(result.execution.ledgerState, "SUBMITTED");
  assert.equal(result.executionAuthorized, false);
  assert.ok(renewals >= 4, "renew before dispatch, callback renewal, after dispatch and post-evaluation");
  assert.deepEqual(calls, ["execute", "release"]);
  assert.equal(Object.hasOwn(result, "leaseToken"), false);
});


test("renews the fencing lease during a long-running broker dispatch", async () => {
  let renewals = 0;
  const result = await runMt5DemoScalpingRunnerCycle({
    scope,
    leaseRepository: { acquire: async () => lease({
      expiresAt: new Date(Date.now() + 3000).toISOString(),
      renew: async () => { renewals++; return true; }
    }) },
    evaluate: async () => ({ status: "ORDER_INTENT_READY_FOR_EXECUTOR", executionAuthorized: false }),
    executeDecision: async () => new Promise(resolve => setTimeout(() => resolve({
      ledgerState: "SUBMITTED", reconciled: false
    }), 1200))
  });
  assert.equal(result.status, "EVALUATED");
  assert.ok(renewals >= 4, "lease must renew before dispatch, during dispatch, and after dispatch");
});

test("executor is never called when the lease is lost before dispatch", async () => {
  let renewals = 0;
  let executed = false;
  const result = await runMt5DemoScalpingRunnerCycle({
    scope,
    leaseRepository: { acquire: async () => lease({
      renew: async () => { renewals++; return renewals === 1; }
    }) },
    evaluate: async () => ({ status: "ORDER_INTENT_READY_FOR_EXECUTOR", executionAuthorized: false }),
    executeDecision: async () => { executed = true; }
  });
  assert.equal(result.status, "ABORTED");
  assert.equal(result.reason, "ACCOUNT_RUNNER_LEASE_LOST");
  assert.equal(executed, false);
});


test("lease heartbeat loss during an in-flight broker dispatch marks cycle aborted and retains ledger state", async () => {
  let renewals = 0;
  let released = false;
  const result = await runMt5DemoScalpingRunnerCycle({
    scope,
    leaseRepository: { acquire: async () => lease({
      expiresAt: new Date(Date.now() + 3000).toISOString(),
      renew: async () => { renewals++; return renewals < 3; },
      release: async () => { released = true; return true; }
    }) },
    evaluate: async () => ({ status: "ORDER_INTENT_READY_FOR_EXECUTOR", executionAuthorized: false }),
    executeDecision: async () => new Promise(resolve => setTimeout(() => resolve({
      ledgerState: "UNKNOWN", idempotencyKey: "mt5-scalp-timeout-reconcile-0001"
    }), 1200))
  });
  assert.equal(result.status, "ABORTED");
  assert.equal(result.reason, "ACCOUNT_RUNNER_LEASE_LOST_AFTER_DISPATCH");
  assert.equal(result.execution.ledgerState, "UNKNOWN");
  assert.equal(result.execution.idempotencyKey, "mt5-scalp-timeout-reconcile-0001");
  assert.equal(result.executionAuthorized, false);
  assert.equal(released, true);
});

test("lease loss after a terminal dispatch preserves the unknown result for reconciliation", async () => {
  let renewals = 0;
  let released = false;
  const result = await runMt5DemoScalpingRunnerCycle({
    scope,
    leaseRepository: { acquire: async () => lease({
      renew: async () => { renewals++; return renewals < 3; },
      release: async () => { released = true; return true; }
    }) },
    evaluate: async () => ({ status: "ORDER_INTENT_READY_FOR_EXECUTOR", executionAuthorized: false }),
    executeDecision: async () => ({ ledgerState: "UNKNOWN", idempotencyKey: "mt5-demo-unknown-0001" })
  });
  assert.equal(result.status, "ABORTED");
  assert.equal(result.reason, "ACCOUNT_RUNNER_LEASE_LOST_AFTER_DISPATCH");
  assert.equal(result.execution.ledgerState, "UNKNOWN");
  assert.equal(result.executionAuthorized, false);
  assert.equal(released, true);
});

test("WAIT decisions never invoke the executor", async () => {
  let executed = false;
  const result = await runMt5DemoScalpingRunnerCycle({
    scope,
    leaseRepository: { acquire: async () => lease() },
    evaluate: async () => ({ status: "WAIT", executionAuthorized: false }),
    executeDecision: async () => { executed = true; }
  });
  assert.equal(result.decision.status, "WAIT");
  assert.equal(executed, false);
});
