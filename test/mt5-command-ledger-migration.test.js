import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("MT5 command ledger is durable, account-scoped and non-executable", async () => {
  const sql = await readFile(new URL("../supabase/migrations/202611290002_mt5_execution_command_ledger.sql", import.meta.url), "utf8");
  for (const fragment of [
    "create table if not exists public.mt5_execution_commands",
    "account_mode text not null check (account_mode in ('DEMO','REAL'))",
    "unique (account_mode, account_ref, idempotency_key)",
    "unique (account_mode, account_ref, sequence)",
    "execution_authorized boolean not null default false check (execution_authorized = false)",
    "status text not null default 'PREPARED' check (status = 'PREPARED')",
    "payload_digest text not null check (payload_digest ~ '^[0-9a-f]{64}$')",
    "payload_signature text not null check (payload_signature ~ '^[0-9a-f]{64}$')",
    "p_payload->>'signature' is distinct from p_payload_signature",
    "for update;",
    "pg_advisory_xact_lock",
    "p_payload->>'signature' is distinct from p_payload_signature",
    "MT5 payload accepted a mismatched signature",
    "mt5-account:",
    "mt5-idempotency:",
    "must increase monotonically",
    "already bound to a different login or broker server",
    "revoke all on public.mt5_execution_commands from public, anon, authenticated",
    "traderwin_prepare_mt5_command",
    "to service_role;"
  ]) assert.ok(sql.includes(fragment), `Missing migration contract: ${fragment}`);
  assert.ok(!sql.includes("create or replace function public.traderwin_claim_mt5_execution_commands"));
});

test("MT5 command ledger integration covers replay, account binding and both account modes", async () => {
  const sql = await readFile(new URL("../test/sql/mt5_execution_command_ledger_integration.sql", import.meta.url), "utf8");
  for (const fragment of [
    "Duplicate idempotency request did not return the original command",
    "different payload digest",
    "'DEMO','mt5-demo-account-1'",
    "'REAL','mt5-real-account-1'",
    "execution_authorized is not false",
    "MT5 command ledger is exposed to browser roles",
    "MT5 account reference was rebound to a different login",
    "repeat('a',64)",
    "repeat('b',64)"
  ]) assert.ok(sql.includes(fragment), `Missing SQL integration case: ${fragment}`);
});

test("MT5 preparation ledger records append-only audit evidence and freezes command envelopes", async () => {
  const sql = await readFile(new URL("../supabase/migrations/202611290002_mt5_execution_command_ledger.sql", import.meta.url), "utf8");
  for (const fragment of [
    "create table if not exists public.mt5_execution_command_events",
    "before update or delete on public.mt5_execution_commands",
    "before update or delete on public.mt5_execution_command_events",
    "insert into public.mt5_execution_command_events",
    "p_payload->>'signature' is distinct from p_payload_signature"
  ]) assert.ok(sql.includes(fragment), `Missing immutable-ledger contract: ${fragment}`);
});
