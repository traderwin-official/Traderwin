import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

test("broker provider approval registry is server-only, scoped and auditable",async()=>{
 const sql=await readFile("supabase/migrations/202612030002_broker_provider_approval_registry.sql","utf8");
 assert.match(sql,/create table if not exists public\.broker_provider_approvals/i);
 assert.match(sql,/unique\(provider_id,api_product,jurisdiction\)/i);
 assert.match(sql,/OFFICIAL_WEBSOCKET/i);
 assert.match(sql,/approval_status in \('DENIED','REVIEW_REQUIRED','DEMO_ONLY','APPROVED'\)/i);
 assert.match(sql,/automated_trading_allowed = true/i);
 assert.match(sql,/third_party_automation_allowed = true/i);
 assert.match(sql,/evidence_sha256 ~ '\^\[0-9a-f\]\{64\}\$'/i);
 assert.match(sql,/approval_status <> 'DEMO_ONLY' or \(real_execution_allowed = false and account_modes = array\['DEMO'\]::text\[\]\)/i);
 assert.match(sql,/alter table public\.broker_provider_approvals enable row level security/i);
 assert.match(sql,/revoke all on public\.broker_provider_approvals,public\.broker_provider_approval_audit\s+from public,anon,authenticated/i);
 assert.match(sql,/create trigger broker_provider_approval_audit_trigger/i);
 assert.match(sql,/create or replace function public\.broker_provider_capability_is_approved/i);
 assert.match(sql,/revoke all on function public\.broker_provider_capability_is_approved/i);
 assert.match(sql,/grant execute on function public\.broker_provider_capability_is_approved/i);
});
test("PostgreSQL CI applies and verifies broker provider approval registry",async()=>{
 const workflow=await readFile(".github/workflows/traderwin-checks.yml","utf8");
 const migration=workflow.indexOf("supabase/migrations/202612030002_broker_provider_approval_registry.sql");
 const integration=workflow.indexOf("test/sql/broker_provider_approval_integration.sql");
 assert.ok(migration>=0,"CI must apply the broker approval migration");
 assert.ok(integration>migration,"CI must exercise the broker approval registry after migration");
});
