import { evaluateMt5DemoScalpingCycle } from "./mt5-demo-scalping-strategy.js";

/**
 * Execute exactly one fenced, owner-bound MT5 DEMO decision cycle.
 *
 * This composes the account lease with the existing read-only strategy
 * evaluator. It deliberately does not enqueue or execute broker orders.
 * A later executor must consume the returned intent only while holding a
 * valid fencing token and must persist/reconcile it through the broker ledger.
 */
export async function runMt5DemoScalpingRunnerCycle({
  leaseRepository,
  scope,
  symbol,
  adapter,
  config,
  lotSize,
  now,
  analyse,
  evaluate = evaluateMt5DemoScalpingCycle
} = {}) {
  if (!leaseRepository || typeof leaseRepository.acquire !== "function" ||
      typeof evaluate !== "function") {
    throw new TypeError("A fenced lease repository and decision evaluator are required.");
  }
  if (scope?.broker !== "MT5" || scope?.accountMode !== "DEMO" ||
      typeof scope?.userId !== "string" || !scope.userId.trim() ||
      typeof scope?.accountRef !== "string" || !scope.accountRef.trim()) {
    throw new TypeError("Runner cycles require an owner-bound MT5 DEMO account.");
  }

  const lease = await leaseRepository.acquire(scope);
  if (!lease) {
    return Object.freeze({
      status: "SKIPPED",
      reason: "ACCOUNT_RUNNER_LEASE_HELD",
      accountRef: scope.accountRef,
      broker: "MT5",
      accountMode: "DEMO",
      executionAuthorized: false
    });
  }

  let result;
  let cycleError;
  try {
    if (lease.userId !== scope.userId || lease.accountRef !== scope.accountRef ||
        typeof lease.leaseToken !== "string" || typeof lease.renew !== "function" ||
        typeof lease.release !== "function") {
      throw new Error("Runner lease identity does not match the requested MT5 DEMO owner.");
    }

    const decision = await evaluate({
      adapter, scope, symbol, config, lotSize, now, analyse
    });

    // A slow evaluator may have outlived its lease. Do not return an order
    // intent to a caller after losing ownership of the account cycle.
    const renewed = await lease.renew();
    if (renewed !== true) {
      result = Object.freeze({
        status: "ABORTED",
        reason: "ACCOUNT_RUNNER_LEASE_LOST",
        accountRef: scope.accountRef,
        broker: "MT5",
        accountMode: "DEMO",
        executionAuthorized: false
      });
    } else {
      result = Object.freeze({
        status: "EVALUATED",
        accountRef: scope.accountRef,
        broker: "MT5",
        accountMode: "DEMO",
        decision,
        executionAuthorized: false
      });
    }
  } catch (error) {
    cycleError = error;
  }

  // Cleanup failure must never silently turn a successful decision into an
  // apparently healthy cycle. Preserve both errors if evaluation and release
  // fail, so operators can diagnose the primary fault and lease cleanup fault.
  try {
    const released = await lease.release();
    if (released !== true) {
      throw new Error("MT5_DEMO_RUNNER_LEASE_RELEASE_NOT_CONFIRMED");
    }
  } catch (releaseError) {
    if (cycleError) {
      throw new AggregateError(
        [cycleError, releaseError],
        "MT5 DEMO runner cycle and lease release both failed."
      );
    }
    throw releaseError;
  }
  if (cycleError) throw cycleError;
  return result;
}
