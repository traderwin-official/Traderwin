import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("MT5 DEMO account guard state is durable, monotonic and RPC-only", async () => {
  const sql = await readFile("supabase/migrations/202612030005_mt5_demo_account_guard_state.sql", "utf8");
  assert.ok(sql.includes("primary key (account_ref, day_key)"));
  assert.ok(sql.includes("account_mode text not null default 'DEMO' check (account_mode = 'DEMO')"));
  assert.ok(sql.includes("references public.mt5_terminal_bindings(account_ref, user_id, account_mode) on delete cascade"));
  assert.ok(sql.includes("baseline_source text not null check (baseline_source = 'MT5_ACCOUNT_HISTORY')"));
  assert.ok(sql.includes("baseline_history_complete boolean not null check (baseline_history_complete)"));
  assert.ok(sql.includes("baseline_history_from <= day_start_at"));
  assert.ok(sql.includes("baseline_history_through >= last_snapshot_at"));
  assert.ok(sql.includes("peak_bot_floating_profit_usd = greatest"));
  assert.ok(sql.includes("day_start_balance = excluded.day_start_balance"));
  assert.ok(sql.includes("baseline_evidence_sha256 = excluded.baseline_evidence_sha256"));
  assert.ok(sql.includes("alter table public.mt5_demo_account_guard_state enable row level security"));
  assert.ok(sql.includes("revoke all on public.mt5_demo_account_guard_state from public, anon, authenticated, service_role"));
  assert.ok(sql.includes("grant execute on function public.mt5_update_demo_account_guard_state"));
  assert.ok(!sql.includes("grant select, insert, update on public.mt5_demo_account_guard_state to service_role"));
});

test("PostgreSQL CI applies and executes the MT5 DEMO guard state migration", async () => {
  const workflow = await readFile(".github/workflows/traderwin-checks.yml", "utf8");
  const migration = workflow.indexOf("supabase/migrations/202612030005_mt5_demo_account_guard_state.sql");
  const integration = workflow.indexOf("test/sql/mt5_demo_account_guard_state_integration.sql");
  assert.ok(migration >= 0);
  assert.ok(integration > migration);
});
