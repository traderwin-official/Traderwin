import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("legacy worker lease table is RLS-protected and service-role-only", async () => {
  const sql = await readFile(new URL("../supabase/migrations/202611290001_traderwin_worker_lease_rls.sql", import.meta.url), "utf8");
  assert.match(sql, /alter table public\.traderwin_worker_leases enable row level security/i);
  assert.match(sql, /revoke all on public\.traderwin_worker_leases from public, anon, authenticated/i);
  assert.match(sql, /grant all on public\.traderwin_worker_leases to service_role/i);
});
