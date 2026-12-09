import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("prop-firm profile submission resolves the server Supabase config before creating its client", async () => {
  const source = await readFile(new URL("../handlers/prop-firm/submit-profile.js", import.meta.url), "utf8");
  assert.match(source, /const supabase = getServerSupabaseConfig\(\)/);
  assert.match(source, /if \(!supabase\.ok\)/);
  assert.match(source, /createClient\(supabase\.url, supabase\.serviceRoleKey/);
  assert.doesNotMatch(source, /const \{ SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY \}/);
});

test("prop-firm profile submission cannot mark a profile verified or enable trading", async () => {
  const source = await readFile(new URL("../handlers/prop-firm/submit-profile.js", import.meta.url), "utf8");
  assert.match(source, /status: "PENDING"/);
  assert.match(source, /rules_source_reviewed: false/);
  assert.match(source, /tradingEnabled: false/);
});
