import { ACCOUNT_MODES, isBrokerCode } from "./broker-adapter-contract.js";

export const REAL_AUTHORIZATION_TTL_MS = 15 * 60 * 1000;
export const REAL_CONNECTION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const validText = value => typeof value === "string" && value.trim().length > 0;

function validRealScope(scope) {
  return scope?.accountMode === "REAL" && validText(scope.userId) &&
    isBrokerCode(scope.broker) && validText(scope.accountRef) && scope.accountRef.length <= 160;
}

export function validateRealAuthorization(authorization, scope, now = Date.now()) {
  if (!validRealScope(scope) || !authorization || authorization.enabled !== true ||
      authorization.userConfirmed !== true || authorization.connectionVerified !== true ||
      !validText(authorization.userId) || !validText(authorization.broker) ||
      !validText(authorization.accountRef) || authorization.userId !== scope.userId ||
      authorization.broker !== scope.broker || authorization.accountRef !== scope.accountRef ||
      !validText(authorization.authorizedAt) || !validText(authorization.expiresAt)) {
    return { ok: false, reason: "REAL_ACCOUNT_NOT_AUTHORIZED" };
  }
  const start = Date.parse(authorization.authorizedAt);
  const end = Date.parse(authorization.expiresAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > now ||
      end <= now || end <= start || end - start > REAL_AUTHORIZATION_TTL_MS) {
    return { ok: false, reason: "REAL_AUTHORIZATION_EXPIRED_OR_INVALID" };
  }
  return { ok: true };
}

export function isActiveMembership(subscription, now = Date.now()) {
  if (!subscription || subscription.service_code !== "REAL_TRADING" ||
      subscription.status !== "ACTIVE") return false;
  const startsAt = subscription.starts_at == null ? null : Date.parse(subscription.starts_at);
  const endsAt = subscription.ends_at == null ? null : Date.parse(subscription.ends_at);
  if ((startsAt !== null && (!Number.isFinite(startsAt) || startsAt > now)) ||
      (endsAt !== null && (!Number.isFinite(endsAt) || endsAt <= now))) return false;
  return true;
}

export function isFreshRealBrokerConnection(connection, scope, now = Date.now(),
  maxAgeMs = REAL_CONNECTION_MAX_AGE_MS) {
  if (!connection || !scope || scope.accountMode !== "REAL" ||
      !isBrokerCode(scope.broker) || connection.provider !== scope.broker ||
      connection.external_account_id !== scope.accountRef ||
      connection.account_mode !== "REAL" || connection.connection_status !== "CONNECTED") return false;
  const verifiedAt = Date.parse(connection.last_verified_at || connection.verified_at || "");
  const age = now - verifiedAt;
  return Number.isFinite(verifiedAt) && age >= 0 && age <= maxAgeMs;
}

/**
 * Build the exact short-lived authorization shape consumed by MT4/MT5 adapters.
 * Inputs must be records loaded by a trusted server using the authenticated user ID.
 * The browser can provide the confirmation event, but never the authorization record.
 */
export function createRealTradingAuthorization({
  profile, subscription, connection, scope, userConfirmed = false,
  featureEnabled = false, now = Date.now()
} = {}) {
  if (!featureEnabled) return { ok: false, reason: "REAL_TRADING_FEATURE_DISABLED" };
  if (!scope || scope.accountMode !== "REAL" || !validText(scope.userId) ||
      !isBrokerCode(scope.broker) || !validText(scope.accountRef) ||
      !ACCOUNT_MODES.includes(scope.accountMode)) {
    return { ok: false, reason: "INVALID_REAL_ACCOUNT_SCOPE" };
  }
  if (profile?.account_mode !== "REAL" || profile.real_trading_enabled !== true ||
      !validText(profile.real_risk_acknowledged_at) ||
      !Number.isFinite(Date.parse(profile.real_risk_acknowledged_at))) {
    return { ok: false, reason: "REAL_ACCOUNT_NOT_RELEASED_OR_RISK_NOT_ACKNOWLEDGED" };
  }
  if (!isActiveMembership(subscription, now)) {
    return { ok: false, reason: "ACTIVE_MEMBERSHIP_REQUIRED" };
  }
  if (!isFreshRealBrokerConnection(connection, scope, now)) {
    return { ok: false, reason: "FRESH_VERIFIED_REAL_BROKER_CONNECTION_REQUIRED" };
  }
  const capabilities = connection.capabilities && typeof connection.capabilities === "object"
    ? connection.capabilities : {};
  if (capabilities.liveValuationVerified !== true) {
    return { ok: false, reason: "REAL_LIVE_USD_VALUATION_NOT_VERIFIED" };
  }
  if (connection.account_currency !== "USD" && capabilities.verifiedUsdValuation !== true) {
    return { ok: false, reason: "REAL_ACCOUNT_USD_VALUATION_REQUIRED" };
  }
  if (userConfirmed !== true) return { ok: false, reason: "EXPLICIT_LIVE_CONFIRMATION_REQUIRED" };

  const authorizedAt = new Date(now).toISOString();
  const expiresAt = new Date(now + REAL_AUTHORIZATION_TTL_MS).toISOString();
  return {
    ok: true,
    authorization: Object.freeze({
      enabled: true,
      userConfirmed: true,
      connectionVerified: true,
      userId: scope.userId,
      broker: scope.broker,
      accountRef: scope.accountRef,
      authorizedAt,
      expiresAt,
      subscriptionId: subscription.id || null,
      connectionVerifiedAt: connection.last_verified_at || connection.verified_at
    })
  };
}

/**
 * Rehydrate a persisted authorization row for trusted server-side adapter use.
 * Never call this with a browser-provided object; pass the row read with the
 * service-role client and the scope derived from the authenticated session.
 */
export function restoreRealTradingAuthorization(record, scope, now = Date.now()) {
  if (!record || record.status !== "ACTIVE" ||
      record.user_id !== scope?.userId || record.broker !== scope?.broker ||
      record.account_ref !== scope?.accountRef ||
      !validText(record.user_confirmed_at) || !validText(record.connection_verified_at)) {
    return { ok: false, reason: "REAL_ACCOUNT_NOT_AUTHORIZED" };
  }
  const authorization = {
    enabled: true,
    userConfirmed: true,
    connectionVerified: true,
    userId: record.user_id,
    broker: record.broker,
    accountRef: record.account_ref,
    authorizedAt: record.authorized_at,
    expiresAt: record.expires_at,
    subscriptionId: record.subscription_id || null,
    connectionVerifiedAt: record.connection_verified_at
  };
  const validation = validateRealAuthorization(authorization, scope, now);
  return validation.ok ? { ok: true, authorization } : validation;
}

/**
 * Revalidate a persisted authorization against all current prerequisites.
 * A still-unexpired authorization is not active if entitlement, broker
 * connection freshness or verified USD valuation has since been withdrawn.
 */
export function isCurrentRealTradingAuthorization({
  record, subscription, connection, scope, now = Date.now()
} = {}) {
  const restored = restoreRealTradingAuthorization(record, scope, now);
  return restored.ok === true &&
    isActiveMembership(subscription, now) &&
    subscription.id === record.subscription_id &&
    isFreshRealBrokerConnection(connection, scope, now) &&
    connection.capabilities?.liveValuationVerified === true &&
    (connection.account_currency === "USD" ||
      connection.capabilities?.verifiedUsdValuation === true);
}
