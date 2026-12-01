import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const migration = await readFile(new URL("../supabase/migrations/202611290001_extensible_broker_connections.sql", import.meta.url), "utf8");

test("broker extension migration adds canonical aliases to the production legacy schema", () => {
  assert.match(migration, /add column if not exists provider text/i);
  assert.match(migration, /add column if not exists external_account_id text/i);
  assert.match(migration, /add column if not exists account_label text/i);
  assert.match(migration, /add column if not exists verified_at timestamptz/i);
  assert.match(migration, /account_identifier_masked/i);
  assert.match(migration, /provider = upper\(coalesce\(nullif\(provider, ''\), upper\(broker\)\)\)/i);
});

test("broker extension migration preserves exact account identity and multi-account uniqueness", () => {
  assert.match(migration, /unique \(user_id, provider, external_account_id\)/i);
  assert.match(migration, /broker_connections_user_provider_account_uidx/i);
  assert.match(migration, /drop constraint %I/i);
  assert.doesNotMatch(migration, /drop table\s+public\.broker_connections/i);
  assert.doesNotMatch(migration, /delete from\s+public\.broker_connections/i);
});

test("legacy broker and canonical provider identifiers stay synchronized", () => {
  assert.match(migration, /create or replace function public\.sync_broker_connection_identity/i);
  assert.match(migration, /new\.broker is distinct from old\.broker/i);
  assert.match(migration, /new\.provider is distinct from old\.provider/i);
  assert.match(migration, /broker_connections_sync_identity/i);
  assert.match(migration, /broker\/provider identity mismatch/i);
});

test("broker and emergency-control constraints accept adapter codes, not arbitrary strings", () => {
  assert.match(migration, /broker ~ '\^\[A-Z\]\[A-Z0-9_\]\{1,31\}\$'/i);
  assert.match(migration, /provider ~ '\^\[A-Z\]\[A-Z0-9_\]\{1,31\}\$'/i);
  assert.match(migration, /bot_emergency_controls_broker_code_check/i);
  assert.match(migration, /transport in \('MT4','MT5','API','FIX'\)/i);
});
