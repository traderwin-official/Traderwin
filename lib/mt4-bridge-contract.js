const validText = value => typeof value === "string" && value.trim().length > 0;
const finite = value => typeof value === "number" && Number.isFinite(value);
const ACCOUNT_MODES = Object.freeze(["DEMO", "REAL"]);

/**
 * REAL authorization is supplied by trusted server-side account/session
 * verification, never copied from a browser request or broker payload.
 * It is short-lived and bound to one user, broker and account reference.
 */
export function validateMt4RealAuthorization(authorization, scope, now = Date.now()) {
  if (!authorization || authorization.enabled !== true ||
      authorization.userConfirmed !== true ||
      authorization.connectionVerified !== true ||
      authorization.userId !== scope?.userId ||
      authorization.broker !== scope?.broker ||
      authorization.accountRef !== scope?.accountRef ||
      !validText(authorization.authorizedAt) ||
      !validText(authorization.expiresAt)) {
    return { ok: false, reason: "REAL_ACCOUNT_NOT_AUTHORIZED" };
  }
  const authorizedAt = Date.parse(authorization.authorizedAt);
  const expiresAt = Date.parse(authorization.expiresAt);
  if (!Number.isFinite(authorizedAt) || !Number.isFinite(expiresAt) ||
      authorizedAt > now || expiresAt <= now || expiresAt <= authorizedAt ||
      expiresAt - authorizedAt > 15 * 60 * 1000) {
    return { ok: false, reason: "REAL_AUTHORIZATION_EXPIRED_OR_INVALID" };
  }
  return { ok: true };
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
  if (!payload || payload.accountMode !== scope.accountMode ||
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
  for (const position of payload.positions) {
    if (!position || !validText(String(position.ticket ?? "")) ||
        position.accountRef !== scope.accountRef ||
        position.accountMode !== scope.accountMode || position.broker !== scope.broker ||
        !["BOT", "MANUAL"].includes(position.source) || !validText(position.symbol) ||
        !["BUY", "SELL"].includes(position.direction) || !finite(position.volume) ||
        position.volume <= 0 || !finite(position.unrealizedProfitUsd) ||
        position.valuationStatus !== "VERIFIED" ||
        (scope.accountMode === "REAL" && position.liveValuationVerified !== true)) {
      return { ok: false, reason: "UNVERIFIED_MT4_POSITION_OR_USD_VALUATION" };
    }
    positions.push(Object.freeze({
      id: String(position.ticket), brokerPositionId: String(position.ticket),
      userId: scope.userId, accountMode: scope.accountMode, broker: scope.broker,
      accountRef: scope.accountRef, source: position.source, status: "OPEN",
      symbol: position.symbol, direction: position.direction, volume: position.volume,
      profitUsd: position.unrealizedProfitUsd, profitCurrency: "USD"
    }));
  }
  return {
    ok: true,
    snapshot: Object.freeze({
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
