import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("MT5 PREPARE delivery migration provides account-bound at-least-once leases only", async () => {
  const sql = await readFile(new URL("../supabase/migrations/202611290003_mt5_prepare_delivery_leases.sql", import.meta.url), "utf8");
  for (const fragment of [
    "create table if not exists public.mt5_execution_command_deliveries",
    "create table if not exists public.mt5_execution_command_delivery_events",
    "state in ('READY','LEASED','ACKNOWLEDGED')",
    "acknowledged_digest ~ '^[0-9a-f]{64}$'",
    "before update or delete on public.mt5_execution_command_delivery_events",
    "where status = 'PREPARED' and execution_authorized = false",
    "create or replace function public.traderwin_claim_mt5_prepare_commands",
    "create or replace function public.traderwin_ack_mt5_prepare_delivery",
    "c.login = p_login",
    "c.broker_server = p_broker_server",
    "c.execution_authorized = false",
    "for update of d skip locked",
    "make_interval(secs => p_lease_seconds)",
    "LEASE_RECLAIMED",
    "TERMINAL_STORED_PREPARE_ONLY",
    "revoke all on function public.traderwin_claim_mt5_prepare_commands",
    "revoke all on function public.traderwin_ack_mt5_prepare_delivery",
    "to service_role;"
  ]) assert.ok(sql.includes(fragment), `Missing MT5 delivery lease contract: ${fragment}`);
  assert.equal((sql.match(/create table if not exists public\\.mt5_execution_command_deliveries/g) || []).length, 1);
  assert.equal((sql.match(/create or replace function public\\.traderwin_claim_mt5_prepare_commands/g) || []).length, 1);
  assert.equal((sql.match(/create or replace function public\\.traderwin_ack_mt5_prepare_delivery/g) || []).length, 1);
  assert.ok(!/submit_mt5_order|modify_mt5_order|close_mt5_order/i.test(sql), "PREPARE delivery migration must not add broker execution APIs");
});

test("MT5 PREPARE delivery integration covers DEMO, REAL isolation, lease recovery and ACLs", async () => {
  const sql = await readFile(new URL("../test/sql/mt5_prepare_delivery_leases_integration.sql", import.meta.url), "utf8");
  for (const fragment of [
    "MT5 DEMO PREPARE command was not leased to its exact terminal",
    "An active MT5 delivery lease was claimed twice",
    "MT5 command was delivered to a different login",
    "wrong-terminal",
    "Exact MT5 delivery acknowledgement retry was not idempotent",
    "Expired MT5 delivery lease was not safely reclaimed",
    "Superseded MT5 delivery lease acknowledged successfully",
    "'REAL','mt5-queue-real-1'",
    "REAL MT5 command crossed into DEMO mode",
    "REAL MT5 PREPARE queue was not isolated to its exact terminal",
    "MT5 PREPARE delivery queue is exposed to browser roles",
    "Service role cannot use the MT5 PREPARE delivery queue"
  ]) assert.ok(sql.includes(fragment), `Missing MT5 delivery integration case: ${fragment}`);
});
