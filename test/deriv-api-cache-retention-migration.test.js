import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

test("Deriv API cache migration expires old quote and signal content within 24 hours",async()=>{
 const sql=await readFile("supabase/migrations/202612030003_deriv_api_cache_retention.sql","utf8");
 assert.match(sql,/alter table public\.scalping_market_ticks[\s\S]*?expires_at timestamptz/i);
 assert.match(sql,/alter table public\.scalping_signal_events[\s\S]*?expires_at timestamptz/i);
 assert.match(sql,/interval '24 hours'/i);
 assert.match(sql,/prune_expired_deriv_api_cache/);
 assert.match(sql,/revoke all on function public\.prune_expired_deriv_api_cache\(\) from public,anon,authenticated/i);
 assert.match(sql,/cron\.schedule\(/);
});
test("PostgreSQL CI applies and exercises the Deriv API cache retention migration",async()=>{
 const workflow=await readFile(".github/workflows/traderwin-checks.yml","utf8");
 const migration=workflow.indexOf("supabase/migrations/202612030003_deriv_api_cache_retention.sql");
 const integration=workflow.indexOf("test/sql/deriv_api_cache_retention_integration.sql");
 assert.ok(migration>=0,"CI must apply the Deriv cache retention migration");
 assert.ok(integration>migration,"CI must test cache expiry after migration");
});
