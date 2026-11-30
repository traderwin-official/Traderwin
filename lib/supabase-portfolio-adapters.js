import {
  isActiveMembership, isFreshRealBrokerConnection, restoreRealTradingAuthorization
} from "./real-account-authorization.js";

/**
 * Supabase persistence/permission adapters for the portfolio coordinator.
 * Pass a server-only Supabase client created with the service-role key.
 * Never import this module into browser code.
 */
export function createSupabasePortfolioAdapters(db, external = {}) {
  if (!db || typeof db.from !== "function" || typeof db.rpc !== "function") {
    throw new TypeError("A server-side Supabase client is required.");
  }
  return {
    async loadState(scope) {
      const { data, error } = await db.from("portfolio_profit_protection_state")
        .select("peak_unrealized_profit_usd,included_position_ids,position_peak_state,membership_version,state_version")
        .eq("user_id", scope.userId).eq("account_mode", scope.accountMode)
        .eq("broker", scope.broker).eq("broker_account_ref", scope.accountRef).maybeSingle();
      if (error) throw new Error("Could not load portfolio protection state.");
      if (!data) return { peakProfitUsd: 0, includedPositionIds: [], positionPeakState: {}, membershipVersion: 0, stateVersion: 0 };
      return {
        peakProfitUsd: Number(data.peak_unrealized_profit_usd),
        includedPositionIds: data.included_position_ids,
        positionPeakState: data.position_peak_state || {},
        membershipVersion: Number(data.membership_version),
        stateVersion: Number(data.state_version)
      };
    },
    async loadPermissions(scope) {
      const { data, error } = await db.from("portfolio_trade_permissions")
        .select("manual_trade_management,bot_trade_management,close_managed_positions,close_manual_trades")
        .eq("user_id", scope.userId).eq("account_mode", scope.accountMode)
        .eq("broker", scope.broker).eq("broker_account_ref", scope.accountRef).maybeSingle();
      if (error) throw new Error("Could not load portfolio permissions.");
      return {
        manageManualTrades: data?.manual_trade_management === true,
        manageBotTrades: data ? data.bot_trade_management === true : scope.accountMode === "DEMO",
        closeManagedPositions: data ? data.close_managed_positions === true : scope.accountMode === "DEMO",
        closeManualTrades: data?.close_manual_trades === true
      };
    },
    async saveState(scope, state, expectedStateVersion) {
      const { data, error } = await db.rpc("save_portfolio_profit_protection_state_v2", {
        p_user_id: scope.userId, p_account_mode: scope.accountMode, p_broker: scope.broker,
        p_broker_account_ref: scope.accountRef, p_peak_profit_usd: state.peakProfitUsd,
        p_current_profit_usd: state.currentProfitUsd, p_protected_floor_usd: state.protectedFloorUsd,
        p_trailing_active: state.trailingActive, p_included_position_ids: state.includedPositionIds,
        p_position_peak_state: state.positionPeakState,
        p_membership_version: state.membershipVersion, p_state_version: state.stateVersion,
        p_expected_state_version: expectedStateVersion, p_last_valuation_at: state.lastValuationAt,
        p_quote_source: state.quoteSource, p_quote_as_of: state.quoteAsOf
      });
      if (error) throw new Error("Could not persist portfolio protection state.");
      return { saved: data === true };
    },
    async isRealExecutionAuthorized(scope) {
      // Independent platform release switch; never trust a legacy authorization
      // table or a row that is not bound to this exact user/broker/account.
      if (scope?.accountMode !== "REAL" || process.env.REAL_EXECUTION_ENABLED !== "true") return false;
      const [authorizationResult, subscriptionResult, connectionResult] = await Promise.all([
        db.from("real_trading_authorizations")
          .select("status,user_id,broker,account_ref,user_confirmed_at,connection_verified_at,authorized_at,expires_at,subscription_id")
          .eq("user_id", scope.userId).eq("broker", scope.broker)
          .eq("account_ref", scope.accountRef).maybeSingle(),
        db.from("user_subscriptions")
          .select("id,service_code,status,starts_at,ends_at")
          .eq("user_id", scope.userId).eq("service_code", "REAL_TRADING").maybeSingle(),
        db.from("broker_connections")
          .select("provider,external_account_id,account_mode,connection_status,verified_at,last_verified_at,account_currency,capabilities")
          .eq("user_id", scope.userId).eq("provider", scope.broker)
          .eq("external_account_id", scope.accountRef).eq("account_mode", "REAL").maybeSingle()
      ]);
      if (authorizationResult.error || subscriptionResult.error || connectionResult.error) {
        throw new Error("Could not verify all REAL execution prerequisites.");
      }
      const now = Date.now();
      const restored = restoreRealTradingAuthorization(authorizationResult.data, scope, now);
      return restored.ok === true &&
        isActiveMembership(subscriptionResult.data, now) &&
        subscriptionResult.data.id === authorizationResult.data.subscription_id &&
        isFreshRealBrokerConnection(connectionResult.data, scope, now) &&
        connectionResult.data.capabilities?.liveValuationVerified === true &&
        (connectionResult.data.account_currency === "USD" ||
          connectionResult.data.capabilities?.verifiedUsdValuation === true);
    },
    loadSnapshot: external.loadSnapshot,
    closePosition: external.closePosition
  };
}
