import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("MT5 DEMO runner lease migration is owner-bound, fenced and service-role only", async () => {
  const sql = await readFile(new URL("../supabase/migrations/202612040001_mt5_demo_scalping_runner_leases.sql", import.meta.url), "utf8");
  assert.match(sql, /account_mode text not null default 'DEMO' check \(account_mode = 'DEMO'\)/);
  assert.match(sql, /foreign key \(account_ref,user_id,account_mode\)[\s\S]*references public\.mt5_terminal_bindings\(account_ref,user_id,account_mode\)/);
  assert.match(sql, /mt5_acquire_demo_scalping_runner_lease/);
  assert.match(sql, /mt5_renew_demo_scalping_runner_lease/);
  assert.match(sql, /mt5_release_demo_scalping_runner_lease/);
  assert.match(sql, /current_lease\.expires_at <= v_now/);
  assert.match(sql, /l\.lease_token=p_lease_token/);
  assert.match(sql, /b\.account_mode='DEMO'[\s\S]*b\.connection_status='CONNECTED'/);
  assert.match(sql, /revoke all on public\.mt5_demo_scalping_runner_leases from public,anon,authenticated,service_role/);
  assert.match(sql, /grant execute on function public\.mt5_acquire_demo_scalping_runner_lease[\s\S]*to service_role/);
});
