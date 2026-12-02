import test from "node:test";
import assert from "node:assert/strict";
import { evaluateRealScalpingReadiness, assertScalpingBrokerExecutionReady } from "../lib/scalping-mode-policy.js";

function mockDb(rows) {
  return { from(table) {
    const query = { table, filters: {}, select() { return this; }, eq(k,v) { this.filters[k]=v; return this; },
      order() { return this; }, limit() { return this; },
      maybeSingle: async () => ({ data: rows[table] ?? null, error: null }) };
    return query;
  }};
}
const now = Date.parse("2026-12-01T12:00:00Z");
const goodRows = {
  trader_profiles: { account_mode:"REAL", real_trading_enabled:true, real_risk_acknowledged_at:"2026-12-01T10:00:00Z" },
  real_execution_authorizations: { status:"AUTHORIZED", risk_acknowledged_at:"2026-12-01T10:00:00Z", broker_verified_at:"2026-12-01T10:00:00Z", authorized_at:"2026-12-01T10:00:00Z", revoked_at:null },
  broker_connections: { provider:"MT5", external_account_id:"acct-real-1", account_mode:"REAL", connection_status:"CONNECTED", verified_at:"2026-12-01T10:00:00Z" },
  bot_mode_profiles: { account_mode:"REAL", broker:"MT5", instrument:"XAUUSD", strategy:"TIGER_SCHEME_QUANTUM_SCALPING", max_risk_per_trade_pct:0.25, max_daily_loss_pct:1 },
  user_subscriptions: { status:"ACTIVE", starts_at:"2026-11-01T00:00:00Z", ends_at:"2027-01-01T00:00:00Z" },
  bot_emergency_controls: { kill_switch_active:false }
};

test("REAL scalping is globally locked by default regardless of account records", async () => {
  const result = await evaluateRealScalpingReadiness({ db:mockDb(goodRows), userId:"u1", broker:"MT5", accountRef:"acct-real-1", env:{}, now });
  assert.equal(result.allowed,false);
  assert.equal(result.reason,"REAL_SCALPING_GLOBAL_RELEASE_LOCKED");
});

test("REAL readiness requires every independent server-owned authorization and risk check", async () => {
  const result = await evaluateRealScalpingReadiness({ db:mockDb(goodRows), userId:"u1", broker:"MT5", accountRef:"acct-real-1", env:{REAL_SCALPING_EXECUTION_ENABLED:"true"}, now });
  assert.equal(result.allowed,true);
  assert.equal(result.orderSubmissionEnabled,false);
  assert.equal(result.maxRiskPerTradePct,0.25);
  assert.equal(result.maxDailyLossPct,1);
  for (const [table,patch] of [
    ["real_execution_authorizations",{status:"LOCKED"}],
    ["broker_connections",{connection_status:"DISCONNECTED"}],
    ["bot_mode_profiles",{max_risk_per_trade_pct:0.5}],
    ["user_subscriptions",{ends_at:"2026-11-30T00:00:00Z"}],
    ["bot_emergency_controls",{kill_switch_active:true}]
  ]) {
    const rows = structuredClone(goodRows); rows[table] = {...rows[table],...patch};
    const denied = await evaluateRealScalpingReadiness({db:mockDb(rows),userId:"u1",broker:"MT5",accountRef:"acct-real-1",env:{REAL_SCALPING_EXECUTION_ENABLED:"true"},now});
    assert.equal(denied.allowed,false,table);
  }
});

test("REAL submission remains blocked without an actual live adapter and explicit readiness", () => {
  assert.throws(() => assertScalpingBrokerExecutionReady({accountMode:"REAL",readiness:{allowed:true,accountMode:"REAL",executionAuthorized:true,orderSubmissionEnabled:false},brokerAdapter:{accountMode:"REAL"},env:{REAL_SCALPING_EXECUTION_ENABLED:"true"}}),/locked|unavailable/);
});

test("DEMO dispatch is paper-only and can never be reported as broker submission", () => {
  const result = assertScalpingBrokerExecutionReady({accountMode:"DEMO",readiness:{allowed:true,accountMode:"DEMO",execution:"WEBSITE_PAPER_ONLY"}});
  assert.deepEqual(result,{accountMode:"DEMO",execution:"WEBSITE_PAPER_ONLY",canSubmitBrokerOrders:false});
});
