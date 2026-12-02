/**
 * Shared MT5 account-mode policy for the DEMO and REAL execution tracks.
 *
 * Both modes use the same account-bound command protocol and lifecycle shape.
 * This module is a hard release gate: neither mode may submit broker orders
 * until its independent release switch is deliberately implemented and tested.
 * REAL is explicitly locked and cannot be enabled through caller-supplied data.
 */
const MODES = new Set(["DEMO", "REAL"]);
const ACTIONS = new Set(["PREPARE", "SUBMIT", "MODIFY", "CLOSE"]);

export function getMt5ModePolicy(accountMode) {
  if (!MODES.has(accountMode)) {
    throw new TypeError("MT5 account mode must be DEMO or REAL.");
  }
  if (accountMode === "DEMO") {
    return Object.freeze({
      accountMode,
      protocolTrack: "SHARED_MT5_V1",
      canPrepare: true,
      canSubmit: false,
      canModify: false,
      canClose: false,
      releaseState: "DEMO_EXECUTION_NOT_YET_ENABLED",
      reason: "DEMO order submission remains disabled until terminal acceptance tests pass."
    });
  }
  return Object.freeze({
    accountMode,
    protocolTrack: "SHARED_MT5_V1",
    canPrepare: true,
    canSubmit: false,
    canModify: false,
    canClose: false,
    releaseState: "REAL_LOCKED",
    reason: "REAL execution requires a separate security review and explicit per-account authorization."
  });
}

/**
 * Enforce mode/action policy at every future command-service boundary.
 * PREPARE means build and persist a non-executable intent only.
 */
export function assertMt5ModeActionAllowed(accountMode, action) {
  const policy = getMt5ModePolicy(accountMode);
  if (!ACTIONS.has(action)) throw new TypeError("Unsupported MT5 command action.");
  if (action === "PREPARE" && policy.canPrepare) return policy;
  if (action === "SUBMIT" && policy.canSubmit) return policy;
  if (action === "MODIFY" && policy.canModify) return policy;
  if (action === "CLOSE" && policy.canClose) return policy;
  throw new Error(policy.reason);
}

/** Verify that an account-bound command is routed only to its exact terminal. */
export function assertMt5AccountBinding(command, terminal) {
  if (!command || !terminal ||
      !MODES.has(command.accountMode) ||
      command.accountMode !== terminal.accountMode ||
      typeof command.accountRef !== "string" || !command.accountRef.trim() ||
      command.accountRef !== terminal.accountRef ||
      !Number.isSafeInteger(command.login) || command.login <= 0 ||
      command.login !== terminal.login ||
      typeof command.server !== "string" || !command.server.trim() ||
      command.server !== terminal.server) {
    throw new Error("MT5 command account mode, account reference, login or broker server mismatch.");
  }
  return true;
}
