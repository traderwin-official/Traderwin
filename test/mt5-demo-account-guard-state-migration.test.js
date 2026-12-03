import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("MT5 DEMO account guard state is durable, monotonic and service-role only", async () => {
  const sql = await readFile("supabase/migrations/202612030005_mt5_demo_account_guard_state.sql", "utf8");
  assert.match(sql, /primary key \\(account_ref, day_key\\)/i);
  assert.match(sql, /baseline_source text not null check \\(baseline_source = 'MT5_ACCOUNT_HISTORY'\\)/i);
  assert.match(sql, /baseline_history_complete boolean not null check \\(baseline_history_complete\\)/i);
  assert.match(sql, /baseline_history_from <= day_start_at/i);
  assert.match(sql, /baseline_history_through >= last_snapshot_at/i);
  assert.match(sql, /peak_bot_floating_profit_usd = greatest/i);
  assert.match(sql, /day_start_balance = excluded\.day_start_balance/i);
  assert.match(sql, /baseline_evidence_sha256 = excluded\.baseline_evidence_sha256/i);
  assert.match(sql, /alter table public\.mt5_demo_account_guard_state enable row level security/i);
  assert.match(sql, /revoke all on public\.mt5_demo_account_guard_state from public, anon, authenticated/i);
  assert.match(sql, /from public, anon, authenticated, service_role/i);
  assert.doesNotMatch(sql, /grant select, insert, update on public\\.mt5_demo_account_guard_state to service_role/i);
  assert.match(sql, /mt5_update_demo_account_guard_state/i);
});

test("PostgreSQL CI applies and executes the MT5 DEMO guard state migration", async () => {
  const workflow = await readFile(".github/workflows/traderwin-checks.yml", "utf8");
  const migration = workflow.indexOf("supabase/migrations/202612030005_mt5_demo_account_guard_state.sql");
  const integration = workflow.indexOf("test/sql/mt5_demo_account_guard_state_integration.sql");
  assert.ok(migration >= 0);
  assert.ok(integration > migration);
});
