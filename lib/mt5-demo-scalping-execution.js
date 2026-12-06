import { createHash, randomUUID } from "node:crypto";
import { runMt5DemoScalpingRunnerCycle } from "./mt5-demo-scalping-runner.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const finitePositive = value => typeof value === "number" && Number.isFinite(value) && value > 0;

function stableKey(parts) {
  return "mt5-scalp-" + createHash("sha256").update(parts.join("|"), "utf8").digest("hex").slice(0, 40);
}

function executionRequest({ capability, scope, jurisdiction, instrument, idempotencyKey, nowMs, intent, decisionId }) {
  const base = {
    requestId: randomUUID(),
    idempotencyKey,
    expiresAt: new Date(nowMs + 25_000).toISOString(),
    userId: scope.userId,
    accountRef: scope.accountRef,
    accountMode: "DEMO",
    capability,
    instrument
  };
  if (capability === "PLACE_MARKET_ORDER") {
    return {
      ...base,
      side: intent.side,
      volume: intent.volume,
      orderType: "MARKET",
      expectedPrice: intent.requestedPrice,
      stopLoss: intent.stopLoss,
      takeProfit: intent.takeProfit,
      clientOrderRef: idempotencyKey,
      strategyDecisionId: decisionId
    };
  }
  return {
    ...base,
    providerPositionId: String(intent.positionTicket),
    volume: intent.volume
  };
}

/**
 * Connect the fenced decision runner to the durable broker execution ledger.
 *
 * The supplied ledger must use an approval-enforced MT5 terminal adapter.
 * The helper never retries a duplicate/UNKNOWN dispatch; it returns the
 * ledger's durable state for reconciliation. Transport acceptance is not a
 * fill, and this function never sets executionAuthorized=true.
 *
 * This coordinator is intentionally not enabled by the current bridge:
 * until the terminal command protocol and EA order handlers are deployed,
 * the approved adapter must not advertise the mutating capabilities.
 */
export async function runMt5DemoScalpingExecutionCycle({
  leaseRepository,
  executionLedger,
  scope,
  jurisdiction,
  symbol,
  adapter,
  config,
  lotSize,
  now = () => Date.now(),
  analyse,
  evaluate
} = {}) {
  if (!executionLedger || typeof executionLedger.execute !== "function") {
    throw new TypeError("A durable broker execution ledger is required.");
  }
  if (scope?.broker !== "MT5" || scope?.accountMode !== "DEMO" ||
      !UUID_RE.test(String(scope?.userId || "")) ||
      !UUID_RE.test(String(scope?.accountRef || "")) ||
      typeof jurisdiction !== "string" || !/^[A-Z]{2}(-[A-Z0-9]{1,8})?$/.test(jurisdiction)) {
    throw new TypeError("Execution requires an owner-bound MT5 DEMO account and explicit jurisdiction.");
  }
  if (typeof now !== "function") throw new TypeError("A decision-cycle clock is required.");

  return runMt5DemoScalpingRunnerCycle({
    leaseRepository, scope, symbol, adapter, config, lotSize, now, analyse, evaluate,
    executeDecision: async ({ decision, scope: heldScope, renewLease }) => {
      const observedNow = now();
      if (!Number.isFinite(observedNow)) throw new TypeError("Execution clock is invalid.");
      const renewBeforeMutation = async () => typeof renewLease === "function" && await renewLease() === true;
      const context = {
        userId: heldScope.userId,
        accountRef: heldScope.accountRef,
        accountMode: "DEMO",
        jurisdiction
      };

      if (decision.status === "ORDER_INTENT_READY_FOR_EXECUTOR") {
        const intent = decision.intent;
        if (intent?.broker !== "MT5" || intent.accountMode !== "DEMO" ||
            intent.accountRef !== heldScope.accountRef || intent.symbol !== symbol ||
            !["BUY", "SELL"].includes(intent.side) || !finitePositive(intent.volume) ||
            !finitePositive(intent.requestedPrice) || !finitePositive(intent.stopLoss) ||
            !finitePositive(intent.takeProfit) || intent.executionAuthorized !== false ||
            !decision.signal?.signalAsOf) {
          throw new Error("MT5 DEMO market intent failed execution-boundary validation.");
        }
        const decisionId = stableKey([
          heldScope.accountRef, symbol, intent.side, decision.signal.signalAsOf,
          String(intent.stopLoss), String(intent.takeProfit)
        ]);
        const idempotencyKey = stableKey([heldScope.accountRef, decisionId, "PLACE_MARKET_ORDER"]);
        const request = executionRequest({
          capability: "PLACE_MARKET_ORDER", scope: heldScope, jurisdiction, instrument: symbol,
          idempotencyKey, nowMs: observedNow, intent, decisionId
        });
        if (!await renewBeforeMutation()) {
          return Object.freeze({ kind: "ENTRY", state: "ABORTED", reason: "ACCOUNT_RUNNER_LEASE_LOST_BEFORE_DISPATCH", idempotencyKey, executionAuthorized: false });
        }
        let result;
        try {
          result = await executionLedger.execute({
            capability: "PLACE_MARKET_ORDER",
            context: { ...context, instrument: symbol, orderType: "MARKET" },
            request
          });
        } catch (error) {
          // The ledger writes UNKNOWN before rethrowing an adapter timeout or
          // ambiguous provider failure. Return the stable key so recovery can
          // reconcile it; the next cycle will hit the same idempotency record.
          return Object.freeze({
            kind: "ENTRY",
            ledger: Object.freeze({
              state: "UNKNOWN",
              idempotencyKey,
              errorCode: /^[A-Z0-9_:-]{1,80}$/.test(String(error?.code || ""))
                ? error.code : "BROKER_DISPATCH_UNKNOWN"
            }),
            reconciled: false,
            executionAuthorized: false
          });
        }
        return Object.freeze({
          kind: "ENTRY",
          ledger: result,
          reconciled: result?.state === "RECONCILED",
          executionAuthorized: false
        });
      }

      if (decision.status === "HALT_REQUIRED") {
        const pendingCancellations = Array.isArray(decision.cancelPendingOrderIntents)
          ? decision.cancelPendingOrderIntents : [];
        // Never close the current book while bot-owned pending orders could
        // immediately reopen exposure. This coordinator cannot yet reconcile
        // broker-confirmed cancellation evidence, so it must stop here.
        const unresolvedPendingOrderIdentityCount = Number.isSafeInteger(decision.unresolvedPendingOrderIdentityCount)
          ? decision.unresolvedPendingOrderIdentityCount : 0;
        const unresolvedBotPositionIdentityCount = Number.isSafeInteger(decision.unresolvedBotPositionIdentityCount)
          ? decision.unresolvedBotPositionIdentityCount : 0;
        if (decision.pendingOrderCancellationBlocked === true || pendingCancellations.length > 0 ||
            decision.positionClosureBlocked === true || unresolvedBotPositionIdentityCount > 0) {
          const pendingBlocked = decision.pendingOrderCancellationBlocked === true ||
            pendingCancellations.length > 0 || unresolvedPendingOrderIdentityCount > 0;
          return Object.freeze({
            kind: "ACCOUNT_PROTECTION",
            state: pendingBlocked ? "BLOCKED_PENDING_ORDER_CANCELLATION" : "BLOCKED_UNRESOLVED_BROKER_IDENTITY",
            cancelPendingOrderIntents: Object.freeze(pendingCancellations),
            unresolvedPendingOrderIdentityCount,
            unresolvedBotPositionIdentityCount,
            closes: Object.freeze([]),
            allReconciled: false,
            executionAuthorized: false
          });
        }
        const intents = Array.isArray(decision.closePositionIntents) ? decision.closePositionIntents : [];
        const results = [];
        for (const intent of intents) {
          if (intent?.broker !== "MT5" || intent.accountMode !== "DEMO" ||
              intent.accountRef !== heldScope.accountRef ||
              !/^[1-9][0-9]{0,19}$/.test(String(intent.positionTicket || "")) ||
              !finitePositive(intent.volume) || typeof intent.symbol !== "string" ||
              !intent.symbol.trim()) {
            throw new Error("MT5 DEMO account-protection close intent failed identity validation.");
          }
          const idempotencyKey = stableKey([
            heldScope.accountRef, String(intent.positionTicket), String(intent.volume),
            decision.reason || "ACCOUNT_PROTECTION_TRIGGERED", "CLOSE_POSITION"
          ]);
          const request = executionRequest({
            capability: "CLOSE_POSITION", scope: heldScope, jurisdiction,
            instrument: intent.symbol, idempotencyKey, nowMs: observedNow, intent,
            decisionId: idempotencyKey
          });
          if (!await renewBeforeMutation()) {
            results.push({ positionTicket: String(intent.positionTicket), state: "ABORTED", errorCode: "ACCOUNT_RUNNER_LEASE_LOST_BEFORE_CLOSE" });
            break;
          }
          try {
            const result = await executionLedger.execute({
              capability: "CLOSE_POSITION",
              context: { ...context, instrument: intent.symbol },
              request
            });
            results.push({ positionTicket: String(intent.positionTicket), ledger: result });
          } catch (error) {
            // Continue across independent bot positions. Each command has its
            // own idempotency key and remains subject to later broker proof.
            results.push({
              positionTicket: String(intent.positionTicket),
              state: "UNKNOWN",
              errorCode: /^[A-Z0-9_:-]{1,80}$/.test(String(error?.code || "")) ? error.code : "CLOSE_DISPATCH_FAILED"
            });
          }
        }
        return Object.freeze({
          kind: "ACCOUNT_PROTECTION",
          closes: Object.freeze(results),
          allReconciled: results.length === intents.length &&
            results.every(item => item.ledger?.state === "RECONCILED"),
          executionAuthorized: false
        });
      }
      throw new Error("The MT5 DEMO execution coordinator received a non-actionable decision.");
    }
  });
}
