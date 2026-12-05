import { evaluateMt5DemoScalpingCycle } from "./mt5-demo-scalping-strategy.js";

/**
 * Execute one owner-bound MT5 DEMO decision cycle.
 *
 * Optional executeDecision is a server-only integration seam for the durable
 * broker ledger + terminal outbox. It is called only for explicit actionable
 * decisions, while the account lease is held. The callback MUST persist its
 * DISPATCHING ledger record before dispatch, must never blind-retry unknown
 * outcomes, and must reconcile broker evidence before declaring a fill.
 *
 * This runner does not itself authorize REAL execution or treat terminal
 * transport acknowledgements as broker fills.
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
  evaluate = evaluateMt5DemoScalpingCycle,
  executeDecision
} = {}) {
  if (!leaseRepository || typeof leaseRepository.acquire !== "function" ||
      typeof evaluate !== "function" ||
      (executeDecision !== undefined && typeof executeDecision !== "function")) {
    throw new TypeError("A fenced lease repository, decision evaluator and optional trusted executor are required.");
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
        typeof lease.leaseToken !== "string" || !lease.leaseToken ||
        typeof lease.renew !== "function" || typeof lease.release !== "function") {
      throw new Error("Runner lease identity does not match the requested MT5 DEMO owner.");
    }

    const decision = await evaluate({
      adapter, scope, symbol, config, lotSize, now, analyse
    });

    // A slow evaluator may have outlived its lease. Do not expose an intent or
    // call a side-effecting executor after ownership has been lost.
    let renewed = await lease.renew();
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
      let execution = null;
      const actionable = decision?.status === "ORDER_INTENT_READY_FOR_EXECUTOR" ||
        decision?.status === "HALT_REQUIRED";
      if (executeDecision && actionable) {
        // Renew immediately before the first external mutation. The fencing
        // token is passed only to trusted server-side code, never returned.
        renewed = await lease.renew();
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
          // Keep the account fence alive while a broker/outbox operation is
          // in flight. A one-time renewal before dispatch is insufficient when
          // a terminal or provider call takes longer than the lease duration.
          let leaseLost = false;
          let renewalInFlight = null;
          const renewFencedLease = async () => {
            if (leaseLost) return false;
            if (renewalInFlight) return renewalInFlight;
            renewalInFlight = lease.renew().then(ok => {
              if (ok !== true) leaseLost = true;
              return ok === true;
            }).catch(() => {
              leaseLost = true;
              return false;
            }).finally(() => { renewalInFlight = null; });
            return renewalInFlight;
          };
          const expiryMs = Date.parse(lease.expiresAt);
          const remainingMs = Number.isFinite(expiryMs) ? Math.max(1000, expiryMs - Date.now()) : 0;
          const heartbeatMs = remainingMs ? Math.max(1000, Math.min(4000, Math.floor(remainingMs / 3))) : 0;
          const heartbeat = heartbeatMs ? setInterval(() => {
            void renewFencedLease();
          }, heartbeatMs) : null;
          try {
            execution = await executeDecision({
              decision, scope, leaseToken: lease.leaseToken,
              renewLease: renewFencedLease
            });
          } finally {
            if (heartbeat) clearInterval(heartbeat);
            if (renewalInFlight) await renewalInFlight;
          }
          // A result from an in-flight request is retained for reconciliation,
          // but a lease loss always makes this cycle unhealthy and unauthorized.
          renewed = !leaseLost && await renewFencedLease();
          if (renewed !== true) {
            result = Object.freeze({
              status: "ABORTED",
              reason: "ACCOUNT_RUNNER_LEASE_LOST_AFTER_DISPATCH",
              accountRef: scope.accountRef,
              broker: "MT5",
              accountMode: "DEMO",
              execution,
              executionAuthorized: false
            });
          }
        }
      }
      if (!result) {
        result = Object.freeze({
          status: "EVALUATED",
          accountRef: scope.accountRef,
          broker: "MT5",
          accountMode: "DEMO",
          decision,
          ...(execution === null ? {} : { execution }),
          executionAuthorized: false
        });
      }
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
