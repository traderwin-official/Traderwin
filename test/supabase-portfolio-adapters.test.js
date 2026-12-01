import test from "node:test";
import assert from "node:assert/strict";
import { createSupabasePortfolioAdapters } from "../lib/supabase-portfolio-adapters.js";

function fakeDb({ rows = {}, rpcResult = true } = {}) {
  const calls = { rpc: [], filters: [] };
  return {
    calls,
    from(table) {
      const query = {
        select(columns) { calls.filters.push({ table, columns }); return this; },
        eq(column, value) { calls.filters.push({ table, column, value }); return this; },
        async maybeSingle() { return { data: rows[table] ?? null, error: null }; }
      };
      return query;
    },
    async rpc(name, args) { calls.rpc.push({ name, args }); return { data: rpcResult, error: null }; }
  };
}
const scope = { userId: "u1", accountMode: "DEMO", broker: "DERIV", accountRef: "acc-1" };
const positionPeakState = { p1: { peakProfitPerUnitUsd: 100, units: 0.6 } };

test("Supabase state adapter maps database columns and returns safe initial state", async () => {
  const db = fakeDb({ rows: { portfolio_profit_protection_state: {
    peak_unrealized_profit_usd: "125.50", included_position_ids: ["a", "b"],
    position_peak_state: positionPeakState, membership_version: 3, state_version: 11
  } } });
  const adapter = createSupabasePortfolioAdapters(db);
  assert.deepEqual(await adapter.loadState(scope), {
    peakProfitUsd: 125.5, includedPositionIds: ["a", "b"], positionPeakState,
    membershipVersion: 3, stateVersion: 11
  });
  const empty = createSupabasePortfolioAdapters(fakeDb());
  assert.deepEqual(await empty.loadState(scope), {
    peakProfitUsd: 0, includedPositionIds: [], positionPeakState: {}, membershipVersion: 0, stateVersion: 0
  });
});

test("missing DEMO permission row enables BOT protection but never includes or closes MANUAL positions", async () => {
  const adapter = createSupabasePortfolioAdapters(fakeDb());
  assert.deepEqual(await adapter.loadPermissions(scope), {
    manageManualTrades: false, manageBotTrades: true, closeManagedPositions: true, closeManualTrades: false
  });
  const realAdapter = createSupabasePortfolioAdapters(fakeDb());
  assert.deepEqual(await realAdapter.loadPermissions({ ...scope, accountMode: "REAL" }), {
    manageManualTrades: false, manageBotTrades: false, closeManagedPositions: false, closeManualTrades: false
  });
});

test("permission values are mapped only from explicit true database flags", async () => {
  const db = fakeDb({ rows: { portfolio_trade_permissions: {
    manual_trade_management: true, bot_trade_management: true, close_managed_positions: false, close_manual_trades: true
  } } });
  const adapter = createSupabasePortfolioAdapters(db);
  assert.deepEqual(await adapter.loadPermissions(scope), {
    manageManualTrades: true, manageBotTrades: true, closeManagedPositions: false, closeManualTrades: true
  });
});

test("state save calls atomic v2 RPC with per-position peak state", async () => {
  const db = fakeDb({ rpcResult: true });
  const adapter = createSupabasePortfolioAdapters(db);
  const state = {
    peakProfitUsd: 100, currentProfitUsd: 80, protectedFloorUsd: 80, trailingActive: true,
    includedPositionIds: ["p1"], positionPeakState, membershipVersion: 5,
    stateVersion: 12, lastValuationAt: "2026-11-12T10:00:00.000Z",
    quoteSource: "Deriv public ticks", quoteAsOf: "2026-11-12T09:59:59.000Z"
  };
  const result = await adapter.saveState(scope, state, 11);
  assert.deepEqual(result, { saved: true });
  assert.equal(db.calls.rpc[0].name, "save_portfolio_profit_protection_state_v2");
  assert.equal(db.calls.rpc[0].args.p_state_version, 12);
  assert.equal(db.calls.rpc[0].args.p_expected_state_version, 11);
  assert.equal(db.calls.rpc[0].args.p_membership_version, 5);
  assert.deepEqual(db.calls.rpc[0].args.p_position_peak_state, positionPeakState);
});

test("REAL portfolio authorization uses the exact active 15-minute account-bound authorization row", async () => {
  const realScope = { ...scope, accountMode: "REAL" };
  const now = Date.now();
  const stamp = new Date(now - 1000).toISOString();
  const record = {
    status: "ACTIVE", user_id: realScope.userId, broker: realScope.broker,
    account_ref: realScope.accountRef, user_confirmed_at: stamp,
    connection_verified_at: stamp, authorized_at: stamp,
    expires_at: new Date(now + 14 * 60 * 1000).toISOString(),
    subscription_id: "sub-1"
  };
  const prerequisiteRows = {
    real_trading_authorizations: record,
    user_subscriptions: {
      id: "sub-1", service_code: "REAL_TRADING", status: "ACTIVE",
      starts_at: new Date(now - 60_000).toISOString(),
      ends_at: new Date(now + 86_400_000).toISOString()
    },
    broker_connections: {
      provider: realScope.broker, external_account_id: realScope.accountRef,
      account_mode: "REAL", connection_status: "CONNECTED",
      verified_at: stamp, account_currency: "USD",
      capabilities: { liveValuationVerified: true }
    }
  };
  const previous = process.env.REAL_EXECUTION_ENABLED;
  try {
    delete process.env.REAL_EXECUTION_ENABLED;
    const complete = createSupabasePortfolioAdapters(fakeDb({ rows: prerequisiteRows }));
    assert.equal(await complete.isRealExecutionAuthorized(realScope), false);

    process.env.REAL_EXECUTION_ENABLED = "true";
    assert.equal(await complete.isRealExecutionAuthorized(realScope), true);

    const expired = createSupabasePortfolioAdapters(fakeDb({
      rows: { ...prerequisiteRows, real_trading_authorizations: {
        ...record, expires_at: new Date(now - 1).toISOString()
      } }
    }));
    assert.equal(await expired.isRealExecutionAuthorized(realScope), false);

    const wrongAccount = createSupabasePortfolioAdapters(fakeDb({
      rows: { ...prerequisiteRows, real_trading_authorizations: { ...record, account_ref: "other-account" } }
    }));
    assert.equal(await wrongAccount.isRealExecutionAuthorized(realScope), false);

    const cancelledSubscription = createSupabasePortfolioAdapters(fakeDb({
      rows: { ...prerequisiteRows, user_subscriptions: {
        ...prerequisiteRows.user_subscriptions, status: "CANCELLED"
      } }
    }));
    assert.equal(await cancelledSubscription.isRealExecutionAuthorized(realScope), false);

    const staleConnection = createSupabasePortfolioAdapters(fakeDb({
      rows: { ...prerequisiteRows, broker_connections: {
        ...prerequisiteRows.broker_connections,
        verified_at: new Date(now - 25 * 60 * 60 * 1000).toISOString()
      } }
    }));
    assert.equal(await staleConnection.isRealExecutionAuthorized(realScope), false);

    const unverifiedValuation = createSupabasePortfolioAdapters(fakeDb({
      rows: { ...prerequisiteRows, broker_connections: {
        ...prerequisiteRows.broker_connections,
        capabilities: { liveValuationVerified: false }
      } }
    }));
    assert.equal(await unverifiedValuation.isRealExecutionAuthorized(realScope), false);

    const legacyOnly = createSupabasePortfolioAdapters(fakeDb({
      rows: { real_execution_authorizations: {
        status: "AUTHORIZED", authorized_at: stamp,
        broker_verified_at: stamp, risk_acknowledged_at: stamp
      } }
    }));
    assert.equal(await legacyOnly.isRealExecutionAuthorized(realScope), false);
  } finally {
    if (previous === undefined) delete process.env.REAL_EXECUTION_ENABLED;
    else process.env.REAL_EXECUTION_ENABLED = previous;
  }
});


test("portfolio adapter resolves broker snapshots and DEMO closes through the configured registry", async () => {
  const calls = [];
  const brokerAdapter = {
    broker: "EXNESS_MT5",
    async loadSnapshot(receivedScope, options) {
      calls.push({ action: "snapshot", receivedScope, options });
      return { userId: receivedScope.userId, accountMode: receivedScope.accountMode,
        broker: receivedScope.broker, accountRef: receivedScope.accountRef,
        positions: [], source: "EXNESS_MT5", asOf: new Date().toISOString(), maxAgeMs: 5000, emergency: {} };
    },
    async closePosition(position, options) {
      calls.push({ action: "close", position, options });
      return { closed: true, status: "DONE" };
    }
  };
  const registry = { get: code => code === "EXNESS_MT5" ? brokerAdapter : null, list: () => ["EXNESS_MT5"] };
  const adapter = createSupabasePortfolioAdapters(fakeDb(), { brokerRegistry: registry });
  const brokerScope = { ...scope, broker: "EXNESS_MT5" };
  await adapter.loadSnapshot(brokerScope);
  const position = {
    userId: "u1", accountMode: "DEMO", broker: "EXNESS_MT5",
    accountRef: "acc-1", brokerPositionId: "ticket-9", source: "BOT"
  };
  const closeOptions = { idempotencyKey: "demo:ticket-9", reason: "TEST" };
  assert.deepEqual(await adapter.closePosition(position, closeOptions), { closed: true, status: "DONE" });
  assert.equal(calls[0].receivedScope, brokerScope);
  assert.deepEqual(calls[1], { action: "close", position, options: closeOptions });

  await assert.rejects(
    () => adapter.loadSnapshot({ ...brokerScope, broker: "UNCONFIGURED_MT5" }),
    /No configured broker adapter/
  );
});

test("REAL portfolio snapshots receive only a freshly revalidated persisted authorization", async () => {
  const now = Date.now();
  const stamp = new Date(now - 1000).toISOString();
  const realScope = { userId: "u1", accountMode: "REAL", broker: "EXNESS_MT5", accountRef: "live-1" };
  const rows = {
    real_trading_authorizations: {
      status: "ACTIVE", user_id: "u1", broker: "EXNESS_MT5", account_ref: "live-1",
      user_confirmed_at: stamp, connection_verified_at: stamp,
      authorized_at: stamp, expires_at: new Date(now + 14 * 60 * 1000).toISOString(),
      subscription_id: "sub-real-1"
    },
    user_subscriptions: {
      id: "sub-real-1", service_code: "REAL_TRADING", status: "ACTIVE",
      starts_at: new Date(now - 60_000).toISOString(),
      ends_at: new Date(now + 86_400_000).toISOString()
    },
    broker_connections: {
      provider: "EXNESS_MT5", external_account_id: "live-1",
      account_mode: "REAL", connection_status: "CONNECTED",
      last_verified_at: stamp, account_currency: "USD",
      capabilities: { liveValuationVerified: true }
    }
  };
  let receivedAuthorization = null;
  const brokerAdapter = {
    broker: "EXNESS_MT5",
    async loadSnapshot(receivedScope, options) {
      assert.deepEqual(receivedScope, realScope);
      receivedAuthorization = options.realAuthorization;
      return { userId: receivedScope.userId, accountMode: receivedScope.accountMode,
        broker: receivedScope.broker, accountRef: receivedScope.accountRef,
        positions: [], source: "EXNESS_MT5", asOf: new Date(now).toISOString(), maxAgeMs: 5000, emergency: {} };
    },
    async closePosition() { throw new Error("REAL monitor must not close through this read path."); }
  };
  const registry = { get: code => code === "EXNESS_MT5" ? brokerAdapter : null, list: () => ["EXNESS_MT5"] };
  const adapter = createSupabasePortfolioAdapters(fakeDb({ rows }), { brokerRegistry: registry, now: () => now });
  await adapter.loadSnapshot(realScope);
  assert.equal(receivedAuthorization?.enabled, true);
  assert.equal(receivedAuthorization?.userId, "u1");
  assert.equal(receivedAuthorization?.broker, "EXNESS_MT5");
  assert.equal(receivedAuthorization?.accountRef, "live-1");

  let called = false;
  const staleRows = {
    ...rows,
    broker_connections: { ...rows.broker_connections, last_verified_at: new Date(now - 25 * 60 * 60 * 1000).toISOString() }
  };
  const staleAdapter = {
    ...brokerAdapter,
    async loadSnapshot() { called = true; return {}; }
  };
  const blocked = createSupabasePortfolioAdapters(fakeDb({ rows: staleRows }), {
    brokerRegistry: { get: () => staleAdapter, list: () => ["EXNESS_MT5"] }, now: () => now
  });
  await assert.rejects(() => blocked.loadSnapshot(realScope), /current account-bound authorization/);
  assert.equal(called, false);
});

test("custom portfolio snapshot overrides still pass the shared identity validator", async () => {
  const adapter = createSupabasePortfolioAdapters(fakeDb(), {
    loadSnapshot: async () => ({
      userId: scope.userId, accountMode: scope.accountMode,
      broker: scope.broker, accountRef: scope.accountRef,
      positions: [{
        id: "p1", userId: "someone-else", accountMode: "DEMO", broker: "DERIV",
        accountRef: "acc-1", source: "BOT", status: "OPEN",
        profitUsd: 2, profitCurrency: "USD"
      }],
      source: "custom", asOf: new Date().toISOString(), maxAgeMs: 5000
    })
  });
  await assert.rejects(() => adapter.loadSnapshot(scope), /snapshot rejected: UNVERIFIED_POSITION_OR_USD_VALUATION/);
});

test("rejects malformed broker registry dependencies immediately", () => {
  assert.throws(
    () => createSupabasePortfolioAdapters(fakeDb(), { brokerRegistry: { get: () => null } }),
    /valid server-side broker adapter registry/
  );
  assert.throws(
    () => createSupabasePortfolioAdapters(fakeDb(), { now: 123 }),
    /clock must be a function/
  );
});


test("registry-backed portfolio snapshots are normalized and rejected when identity or freshness is invalid", async () => {
  const valid = {
    userId: "u1", accountMode: "DEMO", broker: "EXNESS_MT5", accountRef: "acc-1",
    positions: [{
      id: "p1", userId: "u1", accountMode: "DEMO", broker: "EXNESS_MT5",
      accountRef: "acc-1", source: "BOT", status: "OPEN",
      profitUsd: 4.2, profitCurrency: "USD"
    }],
    source: "EXNESS_MT5", asOf: new Date().toISOString(), maxAgeMs: 5000
  };
  const make = snapshot => createSupabasePortfolioAdapters(fakeDb(), {
    brokerRegistry: {
      get: () => ({ broker: "EXNESS_MT5", loadSnapshot: async () => snapshot, closePosition: async () => ({ closed: false }) }),
      list: () => ["EXNESS_MT5"]
    }
  });
  const scope = { userId: "u1", accountMode: "DEMO", broker: "EXNESS_MT5", accountRef: "acc-1" };
  assert.equal((await make(valid).loadSnapshot(scope)).positions[0].profitUsd, 4.2);
  await assert.rejects(() => make({
    ...valid, positions: [{ ...valid.positions[0], accountRef: "other-account" }]
  }).loadSnapshot(scope), /snapshot rejected: UNVERIFIED_POSITION_OR_USD_VALUATION/);
  await assert.rejects(() => make({
    ...valid, asOf: new Date(Date.now() - 60_000).toISOString()
  }).loadSnapshot(scope), /snapshot rejected: STALE_MARKET_DATA/);
});

