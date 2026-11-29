import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("MT5 command ledger is durable, account-scoped and non-executable", async () => {
  const sql = await readFile(new URL("../supabase/migrations/202611290002_mt5_execution_command_ledger.sql", import.meta.url), "utf8");
  assert.match(sql, /create table if not exists public\.mt5_execution_commands/i);
  assert.match(sql, /account_mode text not null check \(account_mode in \('DEMO','REAL'\)\)/i);
  assert.match(sql, /unique \(account_mode, account_ref, idempotency_key\)/i);
  assert.match(sql, /unique \(account_mode, account_ref, sequence\)/i);
  assert.match(sql, /execution_authorized boolean not null default false check \(execution_authorized = false\)/i);
  assert.match(sql, /status text not null default 'PREPARED' check \(status = 'PREPARED'\)/i);
  assert.match(sql, /payload_digest text not null check \(payload_digest ~ '\^\[0-9a-f\]\{64\}\$'\)/i);
  assert.match(sql, /payload_signature text not null check \(payload_signature ~ '\^\[0-9a-f\]\{64\}\
  assert.match(sql, /p_payload->>'signature' is distinct from p_payload_signature/i);
  assert.match(sql, /for update;/i);
  assert.match(sql, /pg_advisory_xact_lock/i);
  assert.match(sql, /must increase monotonically/i);
  assert.match(sql, /already bound to a different login or broker server/i);
  assert.match(sql, /revoke all on public\.mt5_execution_commands from public, anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.traderwin_prepare_mt5_command[\s\S]*?to service_role/i);
  assert.doesNotMatch(sql, /create or replace function public\.traderwin_claim_mt5_execution_commands/i);
});

test("MT5 command ledger integration covers duplicate delivery, digest conflicts and both account modes", async () => {
  const sql = await readFile(new URL("../test/sql/mt5_execution_command_ledger_integration.sql", import.meta.url), "utf8");
  assert.match(sql, /Duplicate idempotency request did not return the original command/);
  assert.match(sql, /different payload digest/);
  assert.match(sql, /'DEMO','mt5-demo-account-1'/);
  assert.match(sql, /'REAL','mt5-real-account-1'/);
  assert.match(sql, /execution_authorized is not false/);
  assert.match(sql, /MT5 command ledger is exposed to browser roles/);
  assert.match(sql, /MT5 account reference was rebound to a different login/);
});

test("MT5 preparation ledger records append-only audit evidence and freezes command envelopes", async () => {
  const sql = await readFile(new URL("../supabase/migrations/202611290002_mt5_execution_command_ledger.sql", import.meta.url), "utf8");
  assert.match(sql, /create table if not exists public[.]mt5_execution_command_events/i);
  assert.match(sql, /before update or delete on public[.]mt5_execution_commands/i);
  assert.match(sql, /before update or delete on public[.]mt5_execution_command_events/i);
  assert.match(sql, /insert into public[.]mt5_execution_command_events/i);
  assert.match(sql, /p_payload->>\x27signature\x27 is distinct from p_payload_signature/i);
});
\)/i);
  assert.match(sql, /p_payload->>'signature' is distinct from p_payload_signature/i);
  assert.match(sql, /for update;/i);
  assert.match(sql, /pg_advisory_xact_lock/i);
  assert.match(sql, /must increase monotonically/i);
  assert.match(sql, /revoke all on public\.mt5_execution_commands from public, anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.traderwin_prepare_mt5_command[\s\S]*?to service_role/i);
  assert.doesNotMatch(sql, /create or replace function public\.traderwin_claim_mt5_execution_commands/i);
});

test("MT5 command ledger integration covers duplicate delivery, digest conflicts and both account modes", async () => {
  const sql = await readFile(new URL("../test/sql/mt5_execution_command_ledger_integration.sql", import.meta.url), "utf8");
  assert.match(sql, /Duplicate idempotency request did not return the original command/);
  assert.match(sql, /different payload digest/);
  assert.match(sql, /'DEMO','mt5-demo-account-1'/);
  assert.match(sql, /'REAL','mt5-real-account-1'/);
  assert.match(sql, /execution_authorized is not false/);
  assert.match(sql, /MT5 command ledger is exposed to browser roles/);
});

test("MT5 preparation ledger records append-only audit evidence and freezes command envelopes", async () => {
  const sql = await readFile(new URL("../supabase/migrations/202611290002_mt5_execution_command_ledger.sql", import.meta.url), "utf8");
  assert.match(sql, /create table if not exists public[.]mt5_execution_command_events/i);
  assert.match(sql, /before update or delete on public[.]mt5_execution_commands/i);
  assert.match(sql, /before update or delete on public[.]mt5_execution_command_events/i);
  assert.match(sql, /insert into public[.]mt5_execution_command_events/i);
  assert.match(sql, /p_payload->>\x27signature\x27 is distinct from p_payload_signature/i);
});
