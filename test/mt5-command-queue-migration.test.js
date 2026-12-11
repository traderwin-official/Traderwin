import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const migrationPath = "supabase/migrations/202612020001_mt5_demo_command_queue.sql";

test("MT5 command queue stores only DEMO execution commands and binds them to an owned terminal", async () => {
  const sql = await readFile(migrationPath, "utf8");
  assert.match(sql, /create table if not exists public\.mt5_terminal_bindings/i);
  assert.match(sql, /account_ref text primary key/i);
  assert.match(sql, /user_id uuid not null references auth\.users\(id\)/i);
  assert.match(sql, /create table if not exists public\.mt5_execution_commands/i);
  assert.match(sql, /foreign key \(account_ref, user_id, account_mode\)\s+references public\.mt5_terminal_bindings\(account_ref, user_id, account_mode\)/i);
  assert.match(sql, /account_mode text not null default 'DEMO' check \(account_mode = 'DEMO'\)/i);
  assert.match(sql, /unique \(account_ref, idempotency_key\)/i);
  assert.match(sql, /unique index if not exists mt5_execution_commands_client_order_uidx/i);
  assert.match(sql, /expires_at <= created_at \+ interval '5 minutes'/i);
  assert.match(sql, /octet_length\(payload::text\) <= 16384/i);
  const commandTable = sql.split("create table if not exists public.mt5_execution_commands")[1].split(");")[0];
  assert.match(commandTable, /account_mode text not null default 'DEMO' check [(]account_mode = 'DEMO'[)]/i);
  assert.doesNotMatch(commandTable, /'REAL'/i);
});

test("MT5 command evidence cannot be attached to a different account's command", async () => {
  const sql = await readFile(migrationPath, "utf8");
  assert.match(sql, /unique [(]id, account_ref[)]/i);
  assert.match(sql, /foreign key [(]command_id, account_ref[)]\s+references public[.]mt5_execution_commands[(]id, account_ref[)]/i);
});


test("MT5 command queue is service-role-only with RLS and no browser grants", async () => {
  const sql = await readFile(migrationPath, "utf8");
  for (const table of ["mt5_terminal_bindings", "mt5_execution_commands", "mt5_execution_command_events"]) {
    assert.match(sql, new RegExp("alter table public\\." + table + " enable row level security", "i"));
    assert.match(sql, new RegExp("revoke all on public\\." + table + " from public, anon, authenticated", "i"));
    assert.match(sql, new RegExp("grant all on public\\." + table + " to service_role", "i"));
  }
  assert.match(sql, /revoke all on function public\.mt5_claim_execution_commands\(text, integer\) from public, anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.mt5_claim_execution_commands\(text, integer\) to service_role/i);
  assert.match(sql, /revoke all on function public\.mt5_ack_execution_command\(text, uuid, text, text, jsonb\) from public, anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.mt5_ack_execution_command\(text, uuid, text, text, jsonb\) to service_role/i);
});

test("MT5 command delivery is heartbeat-gated, idempotently redelivered and never auto-requeued after uncertainty", async () => {
  const sql = await readFile(migrationPath, "utf8");
  assert.match(sql, /b\.connection_status = 'CONNECTED'/i);
  assert.match(sql, /b\.last_heartbeat_at >= v_now - interval '5 seconds'/i);
  assert.match(sql, /for update of c skip locked/i);
  assert.match(sql, /c\.state = 'QUEUED'/i);
  assert.match(sql, /c\.state = 'DELIVERED'/i);
  assert.match(sql, /Unacknowledged deliveries are returned again with the same stable command/i);
  assert.match(sql, /p_outcome is null or p_outcome not in \('RECEIVED','REJECTED','UNKNOWN'\)/i);
  assert.match(sql, /unique \(account_ref, event_id\)/i);
  assert.match(sql, /when 'RECEIVED' then 'ACKNOWLEDGED'/i);
  assert.match(sql, /when 'REJECTED' then 'REJECTED'/i);
  assert.match(sql, /else 'UNKNOWN'/i);
  assert.match(sql, /terminal command state cannot be rewritten/i);
});


test("initial MT5 bridge release can claim control commands but not broker orders", async () => {
  const sql = await readFile("supabase/migrations/202612020002_mt5_control_commands_only.sql", "utf8");
  assert.equal(sql.split("c.command_type in ('START_BOT','STOP_BOT')").length - 1, 2);
  assert.match(sql, /order commands remain unclaimable until a separate execution approval/i);
});


test("MT5 terminal pairing stores unique SHA-256 token hashes only", async () => {
  const sql = await readFile("supabase/migrations/202612020003_mt5_terminal_token_binding.sql", "utf8");
  assert.match(sql, /add column if not exists terminal_token_hash text/i);
  assert.ok(sql.includes("terminal_token_hash ~ '^[0-9a-f]{64}$'"));
  assert.match(sql, /create unique index if not exists mt5_terminal_bindings_token_hash_uidx/i);
  assert.match(sql, /where terminal_token_hash is not null/i);
  assert.match(sql, /raw token is shown once/i);
});


test("MT5 acknowledgement replay requires the exact original event tuple and rejects expired commands", async () => {
  const sql = await readFile("supabase/migrations/202612020004_mt5_acknowledgement_hardening.sql", "utf8");
  assert.match(sql, /v_existing_event\.command_id <> p_command_id/i);
  assert.match(sql, /v_existing_event\.event_type <> p_outcome/i);
  assert.match(sql, /v_existing_event\.evidence is distinct from v_evidence/i);
  assert.match(sql, /terminal event ID was reused with different command evidence/i);
  assert.match(sql, /v_command\.expires_at <= v_now/i);
  assert.match(sql, /terminal command has expired/i);
  assert.match(sql, /revoke all on function public\.mt5_ack_execution_command/i);
  assert.match(sql, /grant execute on function public\.mt5_ack_execution_command/i);
});

test("latest MT5 command claim migration rejects future heartbeats and preserves control-only delivery", async () => {
  const sql = await readFile("supabase/migrations/202612030001_mt5_reject_future_heartbeats.sql", "utf8");
  assert.equal(sql.split("b.last_heartbeat_at <= v_now").length - 1, 2);
  assert.equal(sql.split("c.command_type in ('START_BOT','STOP_BOT')").length - 1, 2);
  assert.equal(sql.split("b.last_heartbeat_at >= v_now - interval '5 seconds'").length - 1, 2);
  assert.match(sql, /c.state = 'QUEUED'/i);
  assert.match(sql, /c.state = 'DELIVERED'/i);
  assert.match(sql, /order and position commands remain unclaimable/i);
  assert.ok(sql.includes("revoke all on function public.mt5_claim_execution_commands(text, integer)"));
  assert.ok(sql.includes("grant execute on function public.mt5_claim_execution_commands(text, integer)"));
});

test("PostgreSQL CI applies the future-heartbeat migration before its integration assertions", async () => {
  const workflow = await readFile(".github/workflows/traderwin-checks.yml", "utf8");
  const migration = workflow.indexOf("supabase/migrations/202612030001_mt5_reject_future_heartbeats.sql");
  const integration = workflow.indexOf("test/sql/mt5_command_queue_integration.sql");
  assert.ok(migration >= 0, "CI must apply the latest MT5 heartbeat migration");
  assert.ok(integration > migration, "the heartbeat migration must run before the integration test");
});


test("latest MT5 acknowledgement repair allows APPLIED only for fully confirmed STOP_BOT", async () => {
  const sql = await readFile("supabase/migrations/202612050001_mt5_stop_applied_ack_repair.sql", "utf8");
  assert.match(sql, /'ACKNOWLEDGED','APPLIED','REJECTED'/i);
  assert.match(sql, /event_type in \('RECEIVED','APPLIED','REJECTED','UNKNOWN'\)/i);
  assert.match(sql, /p_outcome not in \('RECEIVED','APPLIED','REJECTED','UNKNOWN'\)/i);
  assert.match(sql, /if v_command\.command_type = 'STOP_BOT' then/i);
  assert.match(sql, /terminalStatus' = 'CONFIRMED'/i);
  assert.match(sql, /botState' = 'STOPPED'/i);
  assert.match(sql, /pendingOrdersCancelled' is not distinct from 'true'::jsonb/i);
  assert.match(sql, /when 'APPLIED' then 'APPLIED'/i);
  assert.match(sql, /if v_command\.state in \('APPLIED','REJECTED','UNKNOWN'\) then/i);
  assert.match(sql, /order\/position mutations remain disabled/i);
});


test("MT5 market enqueue RPC is service-role-only, DEMO-bound, heartbeat-fenced and idempotent", async () => {
  const sql = await readFile("supabase/migrations/202612110002_mt5_demo_market_intent_enqueue.sql", "utf8");
  assert.match(sql, /coalesce\(auth\.role\(\), ''\) <> 'service_role'/i);
  assert.match(sql, /account_mode = 'DEMO'/i);
  assert.match(sql, /connection_status = 'CONNECTED'/i);
  assert.match(sql, /last_heartbeat_at >= v_now - interval '5 seconds'/i);
  assert.match(sql, /last_heartbeat_at <= v_now/i);
  assert.match(sql, /p_expires_at > v_now \+ interval '60 seconds'/i);
  assert.match(sql, /command_type\s*\) values[\s\S]*'PLACE_MARKET_ORDER'/i);
  assert.match(sql, /on conflict \(account_ref, idempotency_key\) do nothing/i);
  assert.match(sql, /v_command\.payload is distinct from p_payload/i);
  assert.match(sql, /revoke all on function public\.mt5_enqueue_broker_market_order/i);
  assert.match(sql, /grant execute on function public\.mt5_enqueue_broker_market_order[\s\S]*to service_role/i);
});

test("PostgreSQL CI applies the DEMO market enqueue migration and runs its integration test", async () => {
  const workflow = await readFile(".github/workflows/traderwin-checks.yml", "utf8");
  const base = workflow.indexOf("supabase/migrations/202612110001_mt5_server_verified_execution_ack.sql");
  const migration = workflow.indexOf("supabase/migrations/202612110002_mt5_demo_market_intent_enqueue.sql");
  const integration = workflow.indexOf("test/sql/mt5_broker_execution_enqueue_integration.sql");
  assert.ok(base >= 0 && migration > base, "enqueue migration must follow the execution ledger migration");
  assert.ok(integration > migration, "enqueue integration must run after the enqueue migration");
});
