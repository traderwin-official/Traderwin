import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
test("broker execution ledger is unique, private and never equates submission with fill",async()=>{
 const sql=await readFile("supabase/migrations/202612030004_broker_execution_request_ledger.sql","utf8");
 assert.match(sql,/unique\(provider_id,api_product,account_ref,idempotency_key\)/i);
 assert.match(sql,/unique\(provider_id,api_product,account_ref,request_id\)/i);
 assert.match(sql,/state in \('DISPATCHING','SUBMITTED','REJECTED','UNKNOWN','RECONCILED'\)/i);
 assert.match(sql,/Durable broker order idempotency ledger/i);
 assert.match(sql,/reconciliation_evidence_sha256/i);
 assert.match(sql,/Broker execution state cannot be downgraded or resubmitted/i);
 assert.match(sql,/Broker reconciliation requires verified provider evidence/i);
 assert.match(sql,/alter table public\.broker_execution_requests enable row level security/i);
 assert.match(sql,/revoke all on public\.broker_execution_requests from public,anon,authenticated/i);
});
test("PostgreSQL CI applies and tests the broker execution ledger migration",async()=>{
 const workflow=await readFile(".github/workflows/traderwin-checks.yml","utf8");
 const migration=workflow.indexOf("supabase/migrations/202612030004_broker_execution_request_ledger.sql");
 const integration=workflow.indexOf("test/sql/broker_execution_request_ledger_integration.sql");
 assert.ok(migration>=0);
 assert.ok(integration>migration);
});
