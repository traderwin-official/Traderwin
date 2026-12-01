import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const migrationPath = new URL(
  "../supabase/migrations/202612010001_demo_nairobi_day_start_equity.sql",
  import.meta.url
);

test("DEMO day-start equity is reconstructed from the account ledger and Nairobi-day events", async () => {
  const migration = await readFile(migrationPath, "utf8");
  assert.match(migration, /get_demo_paper_account_balance\(p_user_id\)/);
  assert.match(migration, /Africa\/Nairobi/);
  assert.match(migration, /v_current_balance\s*-\s*v_today_realized/);
  assert.match(migration, /realized_at\s*>=\s*v_day_start/);
  assert.match(migration, /security definer/i);
  assert.match(migration, /auth\.role\(\) is distinct from 'service_role'/);
});

test("all active DEMO entry and exit risk paths use one day-start baseline", async () => {
  const migration = await readFile(migrationPath, "utf8");
  for (const routine of [
    "guard_new_demo_paper_session_daily_loss",
    "record_demo_paper_realized_event",
    "guard_demo_paper_trade_risk_budget",
    "guard_demo_manual_batch_risk_budget",
    "open_demo_scalping_paper_trade_batch",
    "open_demo_scalping_paper_trade",
    "close_demo_scalping_paper_trade",
    "close_demo_paper_trade",
    "manage_demo_paper_exit",
    "manage_demo_manual_partial_exit"
  ]) {
    assert.ok(migration.includes(routine), `missing day-start migration coverage: ${routine}`);
  }
  assert.match(migration, /get_demo_paper_day_start_balance\(new\.user_id\)/);
  assert.match(migration, /get_demo_paper_day_start_balance\(p_user_id\)/);
});

test("migration fails closed if expected live function signatures or source patterns drift", async () => {
  const migration = await readFile(migrationPath, "utf8");
  assert.match(migration, /if v_oid is null then raise exception/);
  assert.match(migration, /if v_after = v_before then raise exception/);
  assert.match(migration, /to_regprocedure\('public\.open_demo_scalping_paper_trade_batch/);
  assert.match(migration, /to_regprocedure\('public\.close_demo_scalping_paper_trade/);
});

test("migration preserves DEMO-only service-role access and does not grant authenticated access", async () => {
  const migration = await readFile(migrationPath, "utf8");
  assert.match(migration, /revoke all on function public\.get_demo_paper_day_start_balance\(uuid\)[\s\S]*from public, anon, authenticated/i);
  assert.match(migration, /grant execute on function public\.get_demo_paper_day_start_balance\(uuid\)[\s\S]*to service_role/i);
  assert.doesNotMatch(migration, /grant execute on function public\.get_demo_paper_day_start_balance\(uuid\)[\s\S]*to authenticated/i);
});

test("daily loss lock uses net drawdown from day-start equity, not gross losing deltas", async () => {
  const migration = await readFile(migrationPath, "utf8");
  assert.match(migration, /v_daily_loss := greatest\(0, round\(public\.get_demo_paper_day_start_balance\(new\.user_id\) - public\.get_demo_paper_account_balance\(new\.user_id\), 2\)\)/);
  assert.match(migration, /Could not patch realized-event net daily drawdown/);
  assert.match(migration, /Could not patch DEMO net day-start drawdown/);

  assert.match(migration, /get_demo_paper_day_start_balance\(p_user_id\) - public\.get_demo_paper_account_balance\(p_user_id\)/);
  assert.match(migration, /Could not patch new-session daily-loss baseline/);

});
