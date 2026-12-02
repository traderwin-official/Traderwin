const MODES = new Set(["DEMO", "REAL"]);
const BROKERS = new Set(["DERIV", "MT5"]);
const finite = value => Number.isFinite(Number(value));
const timestampIsValid = value => typeof value === "string" && Number.isFinite(Date.parse(value));

/**
 * Resolve REAL scalping eligibility from independent server-owned records.
 * This is an authorization gate, not an order sender. The global server switch
 * is deliberately false unless explicitly provisioned outside the browser.
 */
export async function evaluateRealScalpingReadiness({
  db, userId, broker, accountRef, env = process.env, now = Date.now()
} = {}) {
  if (!db || typeof db.from !== "function" || typeof userId !== "string" ||
      !userId.trim() || !BROKERS.has(broker) ||
      typeof accountRef !== "string" || !accountRef.trim()) {
    return { allowed: false, reason: "INVALID_REAL_SCALPING_SCOPE" };
  }

  if (env.REAL_SCALPING_EXECUTION_ENABLED !== "true") {
    return { allowed: false, reason: "REAL_SCALPING_GLOBAL_RELEASE_LOCKED" };
  }

  const [profileResult, authResult, connectionResult, modeProfileResult,
    subscriptionResult, emergencyResult] = await Promise.all([
    db.from("trader_profiles").select("account_mode,real_trading_enabled,real_risk_acknowledged_at,max_risk_per_trade_pct,max_daily_loss_pct").eq("user_id", userId).maybeSingle(),
    db.from("real_execution_authorizations").select("status,risk_acknowledged_at,broker_verified_at,authorized_at,revoked_at").eq("user_id", userId).maybeSingle(),
    db.from("broker_connections").select("id,provider,external_account_id,account_mode,connection_status,verified_at").eq("user_id", userId).eq("provider", broker).eq("external_account_id", accountRef).eq("account_mode", "REAL").eq("connection_status", "CONNECTED").maybeSingle(),
    db.from("bot_mode_profiles").select("account_mode,broker,instrument,strategy,max_risk_per_trade_pct,max_daily_loss_pct,profit_giveback_pct").eq("user_id", userId).eq("account_mode", "REAL").maybeSingle(),
    db.from("user_subscriptions").select("status,starts_at,ends_at").eq("user_id", userId).eq("service_code", "REAL_TRADING").eq("status", "ACTIVE").order("ends_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("bot_emergency_controls").select("kill_switch_active").eq("user_id", userId).eq("account_mode", "REAL").eq("broker", broker).eq("broker_account_ref", accountRef).maybeSingle()
  ]);
  for (const result of [profileResult, authResult, connectionResult, modeProfileResult, subscriptionResult, emergencyResult]) {
    if (result?.error) return { allowed: false, reason: "REAL_SCALPING_AUTHORITY_LOOKUP_FAILED" };
  }

  const profile = profileResult.data;
  const authorization = authResult.data;
  const connection = connectionResult.data;
  const modeProfile = modeProfileResult.data;
  const subscription = subscriptionResult.data;
  const emergency = emergencyResult.data;
  const nowMs = typeof now === "number" ? now : Date.parse(now);

  if (!Number.isFinite(nowMs)) return { allowed: false, reason: "INVALID_READINESS_CLOCK" };
  if (!profile || profile.account_mode !== "REAL" || profile.real_trading_enabled !== true ||
      !timestampIsValid(profile.real_risk_acknowledged_at)) {
    return { allowed: false, reason: "REAL_PROFILE_NOT_ENABLED_OR_ACKNOWLEDGED" };
  }
  if (!authorization || authorization.status !== "AUTHORIZED" ||
      !timestampIsValid(authorization.risk_acknowledged_at) ||
      !timestampIsValid(authorization.broker_verified_at) ||
      !timestampIsValid(authorization.authorized_at) || authorization.revoked_at) {
    return { allowed: false, reason: "REAL_EXECUTION_AUTHORIZATION_NOT_ACTIVE" };
  }
  if (!connection || connection.account_mode !== "REAL" || connection.provider !== broker ||
      connection.external_account_id !== accountRef || connection.connection_status !== "CONNECTED" ||
      !timestampIsValid(connection.verified_at)) {
    return { allowed: false, reason: "VERIFIED_REAL_BROKER_CONNECTION_REQUIRED" };
  }
  if (!modeProfile || modeProfile.account_mode !== "REAL" || modeProfile.broker !== broker ||
      !modeProfile.instrument || !modeProfile.strategy ||
      !finite(modeProfile.max_risk_per_trade_pct) || Number(modeProfile.max_risk_per_trade_pct) <= 0 ||
      Number(modeProfile.max_risk_per_trade_pct) > 0.25 ||
      !finite(modeProfile.max_daily_loss_pct) || Number(modeProfile.max_daily_loss_pct) <= 0 ||
      Number(modeProfile.max_daily_loss_pct) > 1) {
    return { allowed: false, reason: "REAL_SCALPING_PROFILE_OUTSIDE_HARD_RISK_CAPS" };
  }
  if (!subscription || subscription.status !== "ACTIVE" ||
      !timestampIsValid(subscription.starts_at) || !timestampIsValid(subscription.ends_at) ||
      Date.parse(subscription.starts_at) > nowMs || Date.parse(subscription.ends_at) <= nowMs) {
    return { allowed: false, reason: "ACTIVE_REAL_TRADING_SUBSCRIPTION_REQUIRED" };
  }
  if (!emergency || emergency.kill_switch_active !== false) {
    return { allowed: false, reason: "REAL_BROKER_KILL_SWITCH_NOT_CONFIRMED_CLEAR" };
  }

  return {
    allowed: true,
    accountMode: "REAL",
    broker,
    accountRef,
    instrument: modeProfile.instrument,
    strategy: modeProfile.strategy,
    maxRiskPerTradePct: Number(modeProfile.max_risk_per_trade_pct),
    maxDailyLossPct: Number(modeProfile.max_daily_loss_pct),
    maxOpenPositions: 15,
    executionAuthorized: true,
    orderSubmissionEnabled: false,
    reason: "REAL_ACCOUNT_PRECHECKS_PASSED_BROKER_SUBMISSION_STILL_RELEASE_GATED"
  };
}

/**
 * Final dispatch guard. No caller-supplied flag can unlock REAL orders.
 * A broker implementation must expose all required operations and the
 * deployment must separately enable the global REAL release switch.
 */
export function assertScalpingBrokerExecutionReady({
  accountMode, readiness, brokerAdapter, env = process.env
} = {}) {
  if (!MODES.has(accountMode)) throw new TypeError("Scalping account mode must be DEMO or REAL.");
  if (accountMode === "DEMO") {
    if (!readiness || readiness.allowed !== true || readiness.accountMode !== "DEMO" ||
        readiness.execution !== "WEBSITE_PAPER_ONLY") {
      throw new Error("A verified DEMO paper execution context is required.");
    }
    return Object.freeze({ accountMode: "DEMO", execution: "WEBSITE_PAPER_ONLY", canSubmitBrokerOrders: false });
  }
  if (env.REAL_SCALPING_EXECUTION_ENABLED !== "true" ||
      !readiness || readiness.allowed !== true || readiness.accountMode !== "REAL" ||
      readiness.executionAuthorized !== true ||
      readiness.orderSubmissionEnabled !== true ||
      !brokerAdapter || brokerAdapter.accountMode !== "REAL" ||
      typeof brokerAdapter.submitOrder !== "function" ||
      typeof brokerAdapter.modifyPosition !== "function" ||
      typeof brokerAdapter.closePosition !== "function" ||
      typeof brokerAdapter.reconcileOrder !== "function") {
    throw new Error("REAL scalping broker execution is locked or its complete broker adapter is unavailable.");
  }
  return Object.freeze({ accountMode: "REAL", execution: "BROKER_LIVE", canSubmitBrokerOrders: true });
}
