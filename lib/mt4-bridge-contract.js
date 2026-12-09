import { validateRealAuthorization as validateSharedRealAuthorization } from "./real-account-authorization.js";

const validText = value => typeof value === "string" && value.trim().length > 0;
const finite = value => typeof value === "number" && Number.isFinite(value);
const ACCOUNT_MODES = Object.freeze(["DEMO", "REAL"]);

/** Shared REAL authorization validator retained under the MT4 contract API. */
export function validateMt4RealAuthorization(authorization, scope, now = Date.now()) {
  return validateSharedRealAuthorization(authorization, scope, now);
}

/**
 * Validates an MT4 portfolio snapshot for DEMO or REAL.
 * REAL requires a separate, short-lived, server-verified user authorization.
 * This is a read/monitoring contract, not proof of order execution readiness.
 */
export function validateMt4PortfolioPayload(payload, scope, {
  now = Date.now(), maxQuoteAgeMs = 5000, maxHeartbeatAgeMs = 5000,
  realAuthorization = null
} = {}) {
  if (!scope || !ACCOUNT_MODES.includes(scope.accountMode) || !validText(scope.userId) ||
      !validText(scope.broker) || !scope.broker.endsWith("_MT4") ||
      !validText(scope.accountRef)) {
    return { ok: false, reason: "INVALID_OR_UNSUPPORTED_MT4_SCOPE" };
  }
  if (scope.accountMode === "REAL") {
    const authorization = validateMt4RealAuthorization(realAuthorization, scope, now);
    if (!authorization.ok) return authorization;
  }
  if (!payload || payload.userId !== scope.userId ||
      payload.accountMode !== scope.accountMode ||
      payload.accountRef !== scope.accountRef || payload.broker !== scope.broker ||
      payload.connected !== true || !validText(payload.quoteSource) ||
      !validText(payload.asOf) || !Number.isSafeInteger(payload.maxQuoteAgeMs) ||
      payload.maxQuoteAgeMs <= 0 || !Array.isArray(payload.positions)) {
    return { ok: false, reason: "UNVERIFIED_MT4_ACCOUNT_OR_SNAPSHOT" };
  }
  const quoteTime = Date.parse(payload.asOf);
  const quoteAge = now - quoteTime;
  if (!Number.isFinite(quoteTime) || quoteAge < 0 ||
      quoteAge > Math.min(maxQuoteAgeMs, payload.maxQuoteAgeMs)) {
    return { ok: false, reason: "STALE_MT4_QUOTES", ageMs: quoteAge };
  }
  const emergency = payload.emergency;
  const heartbeatTime = Date.parse(emergency?.brokerHeartbeatAsOf);
  const heartbeatAge = now - heartbeatTime;
  if (typeof emergency?.marketDataConnected !== "boolean" ||
      typeof emergency?.brokerConnected !== "boolean" ||
      typeof emergency?.killSwitchActive !== "boolean" ||
      !Number.isFinite(heartbeatTime) || heartbeatAge < 0 ||
      heartbeatAge > maxHeartbeatAgeMs) {
    return { ok: false, reason: "MT4_HEARTBEAT_OR_EMERGENCY_STATE_INVALID", ageMs: heartbeatAge };
  }
  const positions = [];
  const seenTickets = new Set();
  for (const position of payload.positions) {
    const ticket = String(position?.ticket ?? "");
    if (!position || !validText(ticket) || seenTickets.has(ticket) ||
        position.accountRef !== scope.accountRef ||
        position.accountMode !== scope.accountMode || position.broker !== scope.broker ||
        !["BOT", "MANUAL"].includes(position.source) || !validText(position.symbol) ||
        !["BUY", "SELL"].includes(position.direction) || !finite(position.volume) ||
        position.volume <= 0 || !finite(position.unrealizedProfitUsd) ||
        position.valuationStatus !== "VERIFIED" ||
        (scope.accountMode === "REAL" && position.liveValuationVerified !== true)) {
      return { ok: false, reason: "UNVERIFIED_MT4_POSITION_OR_USD_VALUATION" };
    }
    seenTickets.add(ticket);
    positions.push(Object.freeze({
      id: ticket, brokerPositionId: ticket,
      userId: scope.userId, accountMode: scope.accountMode, broker: scope.broker,
      accountRef: scope.accountRef, source: position.source, status: "OPEN",
      symbol: position.symbol, direction: position.direction, volume: position.volume,
      profitUsd: position.unrealizedProfitUsd, profitCurrency: "USD"
    }));
  }
  return {
    ok: true,
    snapshot: Object.freeze({
      userId: scope.userId, broker: scope.broker, accountRef: scope.accountRef,
      accountMode: scope.accountMode, connected: true,
      positions: Object.freeze(positions), source: payload.quoteSource,
      asOf: payload.asOf, maxAgeMs: Math.min(maxQuoteAgeMs, payload.maxQuoteAgeMs),
      emergency: Object.freeze({ ...emergency })
    })
  };
}

/**
 * Close validation is mode-aware. REAL closes require a fresh trusted
 * authorization and a live-action confirmation from the server-side workflow.
 * The bridge must independently re-check the account and kill switch.
 */
export function validateMt4CloseRequest(position, {
  broker, accountRef, idempotencyKey, reason, realAuthorization = null,
  scope = null, now = Date.now(), liveActionConfirmed = false,
  killSwitchActive = false
} = {}) {
  const mode = position?.accountMode;
  if (!position || !ACCOUNT_MODES.includes(mode) || position.broker !== broker ||
      position.accountRef !== accountRef || !validText(position.brokerPositionId) ||
      !validText(idempotencyKey) || !validText(reason) ||
      !["BOT", "MANUAL"].includes(position.source) || killSwitchActive === true) {
    return { ok: false, reason: "INVALID_MT4_CLOSE_REQUEST_OR_KILL_SWITCH" };
  }
  if (mode === "REAL") {
    if (!scope || scope.accountMode !== "REAL" || scope.broker !== broker ||
        scope.accountRef !== accountRef || !validText(scope.userId) ||
        liveActionConfirmed !== true) {
      return { ok: false, reason: "REAL_CLOSE_REQUIRES_EXPLICIT_LIVE_CONFIRMATION" };
    }
    const authorization = validateMt4RealAuthorization(realAuthorization, scope, now);
    if (!authorization.ok) return authorization;
  }
  return {
    ok: true,
    request: Object.freeze({
      accountMode: mode,
      ticket: position.brokerPositionId,
      expectedPositionSource: position.source,
      reason,
      idempotencyKey
    })
  };
}
