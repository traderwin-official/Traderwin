import { randomUUID } from "node:crypto";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const validDate = value => typeof value === "string" && Number.isFinite(Date.parse(value));

function oneRow(data, operation) {
  if (!Array.isArray(data) || data.length !== 1 || !data[0] || typeof data[0] !== "object") {
    throw new Error("MT5_DEMO_RUNNER_LEASE_" + operation + "_INVALID_RESPONSE");
  }
  return data[0];
}

/**
 * Service-role repository for atomic, account-scoped MT5 DEMO runner leases.
 * A lease token is a fencing token: a stale worker cannot renew or release a
 * newer worker's lease. This repository does not authorize or submit orders.
 */
export function createMt5DemoScalpingRunnerLeaseRepository({
  db,
  uuid = randomUUID,
  now = () => Date.now(),
  defaultLeaseSeconds = 15
} = {}) {
  if (!db || typeof db.rpc !== "function" || typeof uuid !== "function" ||
      typeof now !== "function" || !Number.isInteger(defaultLeaseSeconds) ||
      defaultLeaseSeconds < 5 || defaultLeaseSeconds > 30) {
    throw new TypeError("A service-role RPC client, UUID generator and valid lease configuration are required.");
  }

  function validateScope(scope) {
    if (scope?.broker !== "MT5" || scope?.accountMode !== "DEMO" ||
        !UUID_RE.test(String(scope?.accountRef || "")) ||
        !UUID_RE.test(String(scope?.userId || ""))) {
      throw new TypeError("Runner leases require the exact owner-bound MT5 DEMO account scope.");
    }
  }

  async function rpc(name, args, operation) {
    const { data, error } = await db.rpc(name, args);
    if (error) throw new Error("MT5_DEMO_RUNNER_LEASE_" + operation + "_FAILED");
    return data;
  }

  return Object.freeze({
    async acquire(scope, { leaseSeconds = defaultLeaseSeconds } = {}) {
      validateScope(scope);
      if (!Number.isInteger(leaseSeconds) || leaseSeconds < 5 || leaseSeconds > 30) {
        throw new RangeError("MT5 runner lease duration must be between 5 and 30 seconds.");
      }
      const token = uuid();
      if (!UUID_RE.test(token)) throw new Error("MT5 runner lease token generator returned an invalid UUID.");
      const row = oneRow(await rpc("mt5_acquire_demo_scalping_runner_lease", {
        p_user_id: scope.userId,
        p_account_ref: scope.accountRef,
        p_lease_token: token,
        p_lease_seconds: leaseSeconds
      }, "ACQUIRE"), "ACQUIRE");
      if (row.acquired === false && row.lease_token == null && row.expires_at == null) return null;
      if (row.acquired !== true || row.lease_token !== token || !validDate(row.expires_at)) {
        throw new Error("MT5_DEMO_RUNNER_LEASE_ACQUIRE_IDENTITY_MISMATCH");
      }
      const expiresAt = Date.parse(row.expires_at);
      if (expiresAt <= now()) throw new Error("MT5_DEMO_RUNNER_LEASE_ACQUIRE_ALREADY_EXPIRED");

      let released = false;
      let currentExpiry = row.expires_at;
      return Object.freeze({
        accountRef: scope.accountRef,
        userId: scope.userId,
        leaseToken: token,
        get expiresAt() { return currentExpiry; },
        async renew({ leaseSeconds: nextSeconds = defaultLeaseSeconds } = {}) {
          if (released) return false;
          if (!Number.isInteger(nextSeconds) || nextSeconds < 5 || nextSeconds > 30) {
            throw new RangeError("MT5 runner lease duration must be between 5 and 30 seconds.");
          }
          const renewed = oneRow(await rpc("mt5_renew_demo_scalping_runner_lease", {
            p_user_id: scope.userId,
            p_account_ref: scope.accountRef,
            p_lease_token: token,
            p_lease_seconds: nextSeconds
          }, "RENEW"), "RENEW");
          if (renewed.renewed !== true || !validDate(renewed.expires_at) ||
              Date.parse(renewed.expires_at) <= now()) {
            return false;
          }
          currentExpiry = renewed.expires_at;
          return true;
        },
        async release() {
          if (released) return false;
          const result = await rpc("mt5_release_demo_scalping_runner_lease", {
            p_user_id: scope.userId,
            p_account_ref: scope.accountRef,
            p_lease_token: token
          }, "RELEASE");
          if (typeof result !== "boolean") {
            throw new Error("MT5_DEMO_RUNNER_LEASE_RELEASE_INVALID_RESPONSE");
          }
          if (result) released = true;
          return result;
        }
      });
    }
  });
}
