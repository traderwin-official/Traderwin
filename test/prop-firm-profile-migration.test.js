import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const sql = await readFile(new URL("../supabase/migrations/202611300004_prop_firm_account_profiles.sql", import.meta.url), "utf8");

test("prop-firm profiles are uniquely scoped to user, broker account, mode, programme and stage", () => {
  assert.match(sql, /unique \(user_id, broker_code, broker_account_ref, account_mode, firm_name, program_name, account_stage\)/i);
});

test("profile verification requires a persisted current-terms reviewer attestation", () => {
  assert.match(sql, /rules_source_reviewed boolean not null default false/i);
  assert.match(sql, /add column if not exists rules_source_reviewed boolean not null default false/i);
  assert.match(sql, /reviewed_by uuid references auth\.users/i);
  assert.match(sql, /reviewed_at timestamptz/i);
});

test("members cannot self-write or self-verify prop-firm rules", () => {
  assert.match(sql, /enable row level security/i);
  assert.match(sql, /using \(auth\.uid\(\) = user_id\)/i);
  assert.match(sql, /revoke all on public\.prop_firm_account_profiles from anon, authenticated/i);
  assert.match(sql, /grant all on public\.prop_firm_account_profiles to service_role/i);
});
