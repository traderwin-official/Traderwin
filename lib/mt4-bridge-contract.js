const validText = value => typeof value === "string" && value.trim().length > 0;
const finite = value => typeof value === "number" && Number.isFinite(value);

/**
 * Validation boundary for a separately hosted MT4 terminal bridge.
 * This file defines and validates the wire contract; it does not claim an MT4
 * terminal is provisioned or connected. REAL execution is deliberately out
 * of scope until a separate security and end-to-end approval process.
 */
export function validateMt4PortfolioPayload(payload, scope, {
  now = Date.now(), maxQuoteAgeMs = 5000, maxHeartbeatAgeMs = 5000
} = {}) {
  if (!scope || scope.accountMode !== "DEMO" || !validText(scope.userId) ||
      !validText(scope.broker) || !scope.broker.endsWith("_MT4") ||
      !validText(scope.accountRef)) {
    return { ok: false, reason: "INVALID_OR_UNSUPPORTED_MT4_SCOPE" };
  }
  if (!payload || payload.accountMode !== "DEMO" || payload.accountRef !== scope.accountRef ||
      payload.broker !== scope.broker || payload.connected !== true ||
      !validText(payload.quoteSource) || !validText(payload.asOf) ||
      !Number.isSafeInteger(payload.maxQuoteAgeMs) || payload.maxQuoteAgeMs <= 0 ||
      !Array.isArray(payload.positions)) {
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
  if (emergency?.marketDataConnected !== true || emergency?.brokerConnected !== true ||
      emergency?.killSwitchActive !== false || !Number.isFinite(heartbeatTime) ||
      heartbeatAge < 0 || heartbeatAge > maxHeartbeatAgeMs) {
    return { ok: false, reason: "MT4_HEARTBEAT_OR_EMERGENCY_STATE_INVALID", ageMs: heartbeatAge };
  }
  const positions = [];
  for (const position of payload.positions) {
    if (!position || !validText(String(position.ticket ?? "")) ||
        position.accountRef !== scope.accountRef || position.accountMode !== "DEMO" ||
        position.broker !== scope.broker || !["BOT", "MANUAL"].includes(position.source) ||
        !validText(position.symbol) || !["BUY", "SELL"].includes(position.direction) ||
        !finite(position.volume) || position.volume <= 0 ||
        !finite(position.unrealizedProfitUsd) || position.valuationStatus !== "VERIFIED") {
      return { ok: false, reason: "UNVERIFIED_MT4_POSITION_OR_USD_VALUATION" };
    }
    positions.push(Object.freeze({
      id: String(position.ticket), brokerPositionId: String(position.ticket),
      userId: scope.userId, accountMode: "DEMO", broker: scope.broker,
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

export function validateMt4CloseRequest(position, {
  broker, accountRef, idempotencyKey, reason
} = {}) {
  if (!position || position.accountMode !== "DEMO" || position.broker !== broker ||
      position.accountRef !== accountRef || !validText(position.brokerPositionId) ||
      !validText(idempotencyKey) || !validText(reason) ||
      !["BOT", "MANUAL"].includes(position.source)) {
    return { ok: false, reason: "INVALID_MT4_DEMO_CLOSE_REQUEST" };
  }
  return {
    ok: true,
    request: Object.freeze({
      accountMode: "DEMO",
      ticket: position.brokerPositionId,
      expectedPositionSource: position.source,
      reason,
      idempotencyKey
    })
  };
}
