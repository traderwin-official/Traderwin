import test from "node:test";
import assert from "node:assert/strict";
import { runMt5DemoScalpingExecutionCycle } from "../lib/mt5-demo-scalping-execution.js";

const scope = {
  userId: "550e8400-e29b-41d4-a716-446655440000",
  accountRef: "550e8400-e29b-41d4-a716-446655440001",
  broker: "MT5",
  accountMode: "DEMO"
};
const lease = {
  userId: scope.userId, accountRef: scope.accountRef,
  leaseToken: "550e8400-e29b-41d4-a716-446655440002",
  renew: async () => true, release: async () => true
};
const entryDecision = {
  status: "ORDER_INTENT_READY_FOR_EXECUTOR",
  executionAuthorized: false,
  signal: { signalAsOf: "2026-12-05T10:00:00.000Z" },
  intent: {
    broker: "MT5", accountMode: "DEMO", accountRef: scope.accountRef,
    symbol: "XAUUSD.a", side: "BUY", volume: 0.01,
    requestedPrice: 4200, stopLoss: 4198, takeProfit: 4204,
    executionAuthorized: false
  }
};

test("coordinator submits one owner-bound market request through the durable ledger under lease", async () => {
  const calls = [];
  const result = await runMt5DemoScalpingExecutionCycle({
    scope, jurisdiction: "KE", symbol: "XAUUSD.a",
    leaseRepository: { acquire: async () => lease },
    executionLedger: { execute: async args => {
      calls.push(args);
      return { state: "SUBMITTED", providerOrderId: "broker-order-1" };
    } },
    evaluate: async () => entryDecision,
    now: () => Date.parse("2026-12-05T10:00:01.000Z")
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].capability, "PLACE_MARKET_ORDER");
  assert.deepEqual(calls[0].context, {
    userId: scope.userId, accountRef: scope.accountRef,
    accountMode: "DEMO", jurisdiction: "KE",
    instrument: "XAUUSD.a", orderType: "MARKET"
  });
  assert.equal(calls[0].request.side, "BUY");
  assert.equal(calls[0].request.volume, 0.01);
  assert.equal(calls[0].request.stopLoss, 4198);
  assert.equal(calls[0].request.takeProfit, 4204);
  assert.match(calls[0].request.idempotencyKey, /^mt5-scalp-[a-f0-9]{40}$/);
  assert.equal(result.execution.ledger.state, "SUBMITTED");
  assert.equal(result.execution.reconciled, false);
  assert.equal(result.executionAuthorized, false);
});


test("lost account lease immediately before broker dispatch prevents any mutation", async () => {
  let renewals = 0;
  let dispatches = 0;
  const fencedLease = {
    ...lease,
    renew: async () => (++renewals < 3),
    release: async () => true
  };
  const result = await runMt5DemoScalpingExecutionCycle({
    scope, jurisdiction: "KE", symbol: "XAUUSD.a",
    leaseRepository: { acquire: async () => fencedLease },
    executionLedger: { execute: async () => { dispatches++; return { state: "SUBMITTED" }; } },
    evaluate: async () => entryDecision,
    now: () => Date.parse("2026-12-05T10:00:01.000Z")
  });
  assert.equal(dispatches, 0);
  assert.equal(result.execution.state, "ABORTED");
  assert.equal(result.execution.reason, "ACCOUNT_RUNNER_LEASE_LOST_BEFORE_DISPATCH");
  assert.equal(result.executionAuthorized, false);
});

test("same signal creates the same idempotency key across runner retries", async () => {
  const keys = [];
  for (let i = 0; i < 2; i++) {
    await runMt5DemoScalpingExecutionCycle({
      scope, jurisdiction: "KE", symbol: "XAUUSD.a",
      leaseRepository: { acquire: async () => lease },
      executionLedger: { execute: async ({ request }) => {
        keys.push(request.idempotencyKey);
        return { state: "SUBMITTED" };
      } },
      evaluate: async () => entryDecision,
      now: () => Date.parse("2026-12-05T10:00:01.000Z")
    });
  }
  assert.equal(keys[0], keys[1]);
});


test("ambiguous provider dispatch is retained as UNKNOWN with the stable reconciliation key", async () => {
  const result = await runMt5DemoScalpingExecutionCycle({
    scope, jurisdiction: "KE", symbol: "XAUUSD.a",
    leaseRepository: { acquire: async () => lease },
    executionLedger: { execute: async () => {
      const error = new Error("provider timed out after dispatch");
      error.code = "TIMEOUT";
      throw error;
    } },
    evaluate: async () => entryDecision,
    now: () => Date.parse("2026-12-05T10:00:01.000Z")
  });
  assert.equal(result.execution.ledger.state, "UNKNOWN");
  assert.equal(result.execution.ledger.errorCode, "TIMEOUT");
  assert.match(result.execution.ledger.idempotencyKey, /^mt5-scalp-[a-f0-9]{40}$/);
  assert.equal(result.execution.reconciled, false);
  assert.equal(result.executionAuthorized, false);
});

test("coordinator dispatches account-guard closes as independent ledger requests", async () => {
  const calls = [];
  const decision = {
    status: "HALT_REQUIRED", reason: "ACCOUNT_PROTECTION_TRIGGERED",
    closePositionIntents: [
      { broker: "MT5", accountMode: "DEMO", accountRef: scope.accountRef,
        positionTicket: "12345", symbol: "XAUUSD.a", side: "BUY", volume: 0.01 },
      { broker: "MT5", accountMode: "DEMO", accountRef: scope.accountRef,
        positionTicket: "12346", symbol: "EURUSD", side: "SELL", volume: 0.02 }
    ]
  };
  const result = await runMt5DemoScalpingExecutionCycle({
    scope, jurisdiction: "KE", symbol: "XAUUSD.a",
    leaseRepository: { acquire: async () => lease },
    executionLedger: { execute: async args => {
      calls.push(args);
      return { state: "SUBMITTED" };
    } },
    evaluate: async () => decision,
    now: () => Date.parse("2026-12-05T10:00:01.000Z")
  });
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.capability === "CLOSE_POSITION"));
  assert.equal(calls[0].request.providerPositionId, "12345");
  assert.equal(calls[1].request.providerPositionId, "12346");
  assert.notEqual(calls[0].request.idempotencyKey, calls[1].request.idempotencyKey);
  assert.equal(result.execution.allReconciled, false);
  assert.equal(result.executionAuthorized, false);
});


test("coordinator blocks position closes while bot pending orders lack confirmed cancellation", async () => {
  let mutations = 0;
  const decision = {
    status: "HALT_REQUIRED", reason: "ACCOUNT_PROTECTION_TRIGGERED",
    cancelPendingOrderIntents: [{
      broker: "MT5", accountMode: "DEMO", accountRef: scope.accountRef,
      orderTicket: "501", symbol: "XAUUSD.a"
    }],
    closePositionIntents: [{
      broker: "MT5", accountMode: "DEMO", accountRef: scope.accountRef,
      positionTicket: "12345", symbol: "XAUUSD.a", side: "BUY", volume: 0.01
    }]
  };
  const result = await runMt5DemoScalpingExecutionCycle({
    scope, jurisdiction: "KE", symbol: "XAUUSD.a",
    leaseRepository: { acquire: async () => lease },
    executionLedger: { execute: async () => { mutations++; return { state: "SUBMITTED" }; } },
    evaluate: async () => decision,
    now: () => Date.parse("2026-12-05T10:00:01.000Z")
  });
  assert.equal(mutations, 0);
  assert.equal(result.execution.state, "BLOCKED_PENDING_ORDER_CANCELLATION");
  assert.equal(result.execution.cancelPendingOrderIntents[0].orderTicket, "501");
  assert.deepEqual(result.execution.closes, []);
  assert.equal(result.execution.allReconciled, false);
  assert.equal(result.executionAuthorized, false);
});

test("account-protection close loop stops issuing mutations as soon as the lease is lost", async () => {
  let renewals = 0;
  const dispatched = [];
  const fencedLease = {
    ...lease,
    renew: async () => {
      renewals++;
      return renewals !== 4;
    },
    release: async () => true
  };
  const decision = {
    status: "HALT_REQUIRED", reason: "ACCOUNT_PROTECTION_TRIGGERED",
    closePositionIntents: [
      { broker: "MT5", accountMode: "DEMO", accountRef: scope.accountRef,
        positionTicket: "12345", symbol: "XAUUSD.a", side: "BUY", volume: 0.01 },
      { broker: "MT5", accountMode: "DEMO", accountRef: scope.accountRef,
        positionTicket: "12346", symbol: "EURUSD", side: "SELL", volume: 0.02 }
    ]
  };
  const result = await runMt5DemoScalpingExecutionCycle({
    scope, jurisdiction: "KE", symbol: "XAUUSD.a",
    leaseRepository: { acquire: async () => fencedLease },
    executionLedger: { execute: async args => {
      dispatched.push(args.request.providerPositionId);
      return { state: "SUBMITTED" };
    } },
    evaluate: async () => decision,
    now: () => Date.parse("2026-12-05T10:00:01.000Z")
  });
  assert.deepEqual(dispatched, ["12345"]);
  assert.equal(result.execution.closes.length, 2);
  assert.equal(result.execution.closes[1].state, "ABORTED");
  assert.equal(result.execution.closes[1].errorCode, "ACCOUNT_RUNNER_LEASE_LOST_BEFORE_CLOSE");
  assert.equal(result.execution.allReconciled, false);
});

test("coordinator rejects REAL scope and malformed strategy intents before ledger dispatch", async () => {
  let calls = 0;
  const deps = {
    scope, jurisdiction: "KE", symbol: "XAUUSD.a",
    leaseRepository: { acquire: async () => lease },
    executionLedger: { execute: async () => { calls++; return { state: "SUBMITTED" }; } },
    evaluate: async () => entryDecision,
    now: () => Date.parse("2026-12-05T10:00:01.000Z")
  };
  await assert.rejects(() => runMt5DemoScalpingExecutionCycle({
    ...deps, scope: { ...scope, accountMode: "REAL" }
  }), /MT5 DEMO account/);
  await assert.rejects(() => runMt5DemoScalpingExecutionCycle({
    ...deps, evaluate: async () => ({
      ...entryDecision,
      intent: { ...entryDecision.intent, accountRef: "550e8400-e29b-41d4-a716-446655440099" }
    })
  }), /execution-boundary validation/);
  assert.equal(calls, 0);
});


test("coordinator blocks position closes when pending-order broker identity is unresolved", async () => {
  let mutations = 0;
  const decision = {
    status: "HALT_REQUIRED", reason: "ACCOUNT_PROTECTION_TRIGGERED",
    pendingOrderCancellationBlocked: true,
    unresolvedPendingOrderIdentityCount: 1,
    cancelPendingOrderIntents: [],
    closePositionIntents: [{
      broker: "MT5", accountMode: "DEMO", accountRef: scope.accountRef,
      positionTicket: "12345", symbol: "XAUUSD.a", side: "BUY", volume: 0.01
    }]
  };
  const result = await runMt5DemoScalpingExecutionCycle({
    scope, jurisdiction: "KE", symbol: "XAUUSD.a",
    leaseRepository: { acquire: async () => lease },
    executionLedger: { execute: async () => { mutations++; return { state: "SUBMITTED" }; } },
    evaluate: async () => decision,
    now: () => Date.parse("2026-12-05T10:00:01.000Z")
  });
  assert.equal(mutations, 0);
  assert.equal(result.execution.state, "BLOCKED_PENDING_ORDER_CANCELLATION");
  assert.equal(result.execution.unresolvedPendingOrderIdentityCount, 1);
  assert.deepEqual(result.execution.closes, []);
  assert.equal(result.execution.allReconciled, false);
  assert.equal(result.executionAuthorized, false);
});


test("coordinator blocks every account close when any bot position lacks a broker ticket", async () => {
  let mutations = 0;
  const decision = {
    status: "HALT_REQUIRED", reason: "ACCOUNT_PROTECTION_TRIGGERED",
    positionClosureBlocked: true,
    unresolvedBotPositionIdentityCount: 1,
    closePositionIntents: [{
      broker: "MT5", accountMode: "DEMO", accountRef: scope.accountRef,
      positionTicket: "12345", symbol: "XAUUSD.a", side: "BUY", volume: 0.01
    }]
  };
  const result = await runMt5DemoScalpingExecutionCycle({
    scope, jurisdiction: "KE", symbol: "XAUUSD.a",
    leaseRepository: { acquire: async () => lease },
    executionLedger: { execute: async () => { mutations++; return { state: "SUBMITTED" }; } },
    evaluate: async () => decision,
    now: () => Date.parse("2026-12-05T10:00:01.000Z")
  });
  assert.equal(mutations, 0);
  assert.equal(result.execution.state, "BLOCKED_UNRESOLVED_BROKER_IDENTITY");
  assert.equal(result.execution.unresolvedBotPositionIdentityCount, 1);
  assert.deepEqual(result.execution.closes, []);
  assert.equal(result.execution.allReconciled, false);
  assert.equal(result.executionAuthorized, false);
});
