import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {manageTradesIndependently} from "../lib/scalping-trade-concurrency.js";

test("retired website-paper worker cannot open new entries but may reconcile existing open positions", async () => {
 const permissions=await readFile(new URL("../lib/scalping-session-eligibility.js",import.meta.url),"utf8");
 const worker=await readFile(new URL("../services/scalping-worker/index.js",import.meta.url),"utf8");
 assert.match(permissions,/const entryEnabled = false/);
 assert.match(permissions,/const manageOpen = hasOpenTrade === true/);
 assert.match(permissions,/include: manageOpen/);
 assert.match(worker,/scalpingSessionPermissions/);
 assert.match(worker,/entryEnabled/);
 assert.match(worker,/manageOpen/);
});

test("scalping portfolio migration allows up to 15 positions with a 1 percent aggregate open-risk cap",async()=>{
 const sql=await readFile(new URL("../supabase/migrations/202611260002_scalping_multi_position_portfolio.sql",import.meta.url),"utf8");
 assert.match(sql,/max_open_positions between 1 and 15/);
 assert.match(sql,/least\(v_preference\.max_open_positions,v_session\.max_open_positions,15\)/);
 assert.match(sql,/v_total_risk_limit := least\(greatest\(0,v_session\.starting_balance \* 0\.01 - v_daily_loss\)/);
 assert.match(sql,/v_open_risk \+ p_risk_amount > v_total_risk_limit/);
 assert.match(sql,/drop index if exists public\.demo_paper_one_open_trade_per_user/);
 assert.match(sql,/drop index if exists public\.demo_paper_one_open_bot_trade_per_session/);
 assert.match(sql,/demo_paper_sessions_max_open_positions_check/);
 assert.match(sql,/pg_advisory_xact_lock\(hashtextextended\(p_user_id::text, 0\)\)/);
 assert.match(sql,/SCALPING_INSTRUMENT_NOT_APPROVED/);
 assert.match(sql,/a\.status='APPROVED' and a\.is_active=true/);
 assert.match(sql,/a\.approved_at is not null and a\.approved_by is not null/);
});

test("base scalping execution guard retains DEMO-only consent and daily risk protections",async()=>{
 const sql=await readFile(new URL("../supabase/migrations/202611260001_scalping_demo_execution_guard.sql",import.meta.url),"utf8");
 assert.match(sql,/open_demo_scalping_paper_trade/);
 assert.match(sql,/p_risk_pct > 0\.25/);
 assert.match(sql,/max_daily_loss_pct,1\.00/);
 assert.match(sql,/paper_execution_enabled boolean not null default false/);
 assert.match(sql,/paper_execution_enabled is not true/);
 assert.match(sql,/CURRENT_ACCOUNT_MODE_NOT_DEMO/);
 assert.match(sql,/from public\.trader_profiles/);
 assert.match(sql,/to service_role/);
 assert.match(sql,/from public, anon, authenticated/);
});

test("paper adapter requires and forwards the worker lease token to the fenced database RPC",async()=>{
 const s=await readFile(new URL("../lib/scalping-paper-adapter.js",import.meta.url),"utf8");
 assert.match(s,/typeof leaseToken !== "string" \|\| !leaseToken/);
 assert.match(s,/open_demo_scalping_paper_trade_batch_with_lease/);
 assert.match(s,/p_entries:entries/);
 assert.match(s,/p_lease_token:leaseToken/);
});
test("atomic scalping batch RPC creates up to 15 positions with portfolio-wide checks",async()=>{
 const sql=await readFile(new URL("../supabase/migrations/202611260008_scalping_atomic_batch_entries.sql",import.meta.url),"utf8");
 assert.match(sql,/open_demo_scalping_paper_trade_batch_with_lease/);
 assert.match(sql,/jsonb_array_length\(p_entries\) > 15/);
 assert.match(sql,/pg_advisory_xact_lock/);
 assert.match(sql,/SCALPING_MAX_OPEN_POSITIONS/);
 assert.match(sql,/SCALPING_TOTAL_OPEN_RISK_LIMIT/);
 assert.match(sql,/SCALPING_DAILY_LOSS_LIMIT/);
 assert.match(sql,/scalping_batch_index/);
 assert.match(sql,/to service_role/);
});
test("worker registers every trade ID returned by one atomic entry batch",async()=>{
 const source=await readFile(new URL("../services/scalping-worker/index.js",import.meta.url),"utf8");
 assert.match(source,/Array\.isArray\(opened\.trade_ids\)/);
 assert.match(source,/\.in\("id",tradeIds\)/);
 assert.match(source,/state\.paperEntries\+=Number\(opened\.opened_count\)/);
});
test("lease-fenced database entry locks and validates the live lease before opening a paper trade",async()=>{
 const sql=await readFile(new URL("../supabase/migrations/202611260003_scalping_worker_lease_fencing.sql",import.meta.url),"utf8");
 assert.match(sql,/open_demo_scalping_paper_trade_with_lease/);
 assert.match(sql,/from public\.scalping_worker_leases[\s\S]*for update/);
 assert.match(sql,/lease_token is distinct from p_lease_token/);
 assert.match(sql,/lease_until <= clock_timestamp\(\)/);
 assert.match(sql,/SCALPING_WORKER_LEASE_NOT_OWNED/);
 assert.match(sql,/return public\.open_demo_scalping_paper_trade/);
});

test("scalping position mark and exit writes are fenced by the active worker lease",async()=>{
 const sql=await readFile(new URL("../supabase/migrations/202611260004_scalping_worker_management_lease_fencing.sql",import.meta.url),"utf8");
 assert.match(sql,/mark_demo_scalping_paper_trade_with_lease/);
 assert.match(sql,/manage_demo_scalping_paper_exit_with_lease/);
 assert.match(sql,/lease_token is distinct from p_lease_token/);
 assert.match(sql,/lease_until <= clock_timestamp\(\)/);
 assert.match(sql,/trade_origin='BOT'/);
 assert.match(sql,/metadata->>'strategy'='TIGER_SCHEME_QUANTUM_SCALPING'/);
});


test("market-gated worker manages each open DEMO position independently", async () => {
 const locks=new Set(),finished=[];
 let releaseA;
 const waitA=new Promise(resolve=>{releaseA=resolve;});
 const run=manageTradesIndependently({
  trades:[{id:"A"},{id:"B"},{id:"B"}],locks,
  manage:async trade=>{if(trade.id==="A")await waitA;finished.push(trade.id);}
 });
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(finished,["B"]);
 assert.deepEqual([...locks],["A"]);
 releaseA();
 assert.equal(await run,true);
 assert.deepEqual(finished.sort(),["A","B"]);
 assert.equal(locks.size,0);
});

test("all 15 positions are evaluated in the same tick management cycle",async()=>{
 const locks=new Set(),started=[],completed=[];
 let release;
 const gate=new Promise(resolve=>{release=resolve;});
 const trades=Array.from({length:15},(_,i)=>({id:"position-"+(i+1)}));
 const run=manageTradesIndependently({
  trades,locks,
  manage:async trade=>{started.push(trade.id);await gate;completed.push(trade.id);}
 });
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(started.length,15);
 assert.equal(locks.size,15);
 release();
 assert.equal(await run,true);
 assert.equal(completed.length,15);
 assert.equal(locks.size,0);
});
test("one position-management error is isolated from other open positions", async () => {
 const locks=new Set(),finished=[],errors=[];
 const ok=await manageTradesIndependently({
  trades:[{id:"A"},{id:"B"},{id:"C"}],locks,
  manage:async trade=>{finished.push(trade.id);if(trade.id==="B")throw new Error("isolated exit failure");},
  onError:(error,trade)=>errors.push([trade.id,error.message])
 });
 assert.equal(ok,false);
 assert.deepEqual(finished.sort(),["A","B","C"]);
 assert.deepEqual(errors,[["B","isolated exit failure"]]);
 assert.equal(locks.size,0);
});


test("emergency kill switch blocks new atomic entries while the worker still manages existing open positions",async()=>{
 const worker=await readFile(new URL("../services/scalping-worker/index.js",import.meta.url),"utf8");
 const migration=await readFile(new URL("../supabase/migrations/202611260008_scalping_atomic_batch_entries.sql",import.meta.url),"utf8");
 const tick=worker.slice(worker.indexOf("async function publishTick("),worker.indexOf("\nfunction closeSocket"));
 assert.ok(tick.indexOf("manageOpenTrades(wanted.instrument,payload)")<tick.indexOf("if(!leaseOwned||stopping||!wanted.sessions.some(x=>x.entryEnabled))return"),"open-position management must start before the new-entry gate");
 assert.match(migration,/from public\.demo_paper_emergency_controls e[\s\S]*?e\.entries_blocked[\s\S]*?KILL_SWITCH_ACTIVE/);
 assert.match(migration,/where e\.user_id=p_user_id[\s\S]*?e\.broker_account_ref=v_session\.broker_account_ref/);
});


test("legacy worker readiness script checks its actual single-entry and exit RPCs", async () => {
 const source=await readFile(new URL("../scripts/check-scalping-runtime-readiness.js",import.meta.url),"utf8");
 assert.match(source,/"open_demo_scalping_paper_trade_with_lease"/);
 assert.match(source,/"mark_demo_scalping_paper_trade_with_lease"/);
 assert.match(source,/"manage_demo_scalping_paper_exit_with_lease"/);
 assert.doesNotMatch(source,/"open_demo_scalping_paper_trade_batch_with_lease"/);
 assert.doesNotMatch(source,/"get_demo_scalping_entry_batch_with_lease"/);
});

test("platform foundation and legacy compatibility migrations retain valid SQL structure", async () => {
 const foundation=await readFile(new URL("../supabase/migrations/202611120002_platform_foundation.sql",import.meta.url),"utf8");
 const compatibility=await readFile(new URL("../supabase/migrations/202611120012_legacy_schema_compatibility.sql",import.meta.url),"utf8");
 assert.match(foundation,/create table if not exists public\.market_instruments/);
 assert.match(foundation,/alter table public\.market_instruments enable row level security/);
 assert.match(compatibility,/do \$\$\s*declare[\s\S]*?end;\s*\$\$;/i);
 assert.doesNotMatch(compatibility,/do \$\s*declare/i);
});

test("market-intelligence WAIT decision exits before any paper-entry attempt", async () => {
 const source=await readFile(new URL("../services/scalping-worker/index.js",import.meta.url),"utf8");
 const start=source.indexOf('if(gate.decision!=="SIGNAL_READY_FOR_RISK_GATE"');
 const end=source.indexOf('state.lastEntryReason=null;',start);
 const blocked=source.slice(start,end);
 assert.match(blocked,/state\.lastEntryReason=/);
 assert.match(blocked,/return;/);
 assert.doesNotMatch(blocked,/saveSignal|openScalpingPaperPosition/);
});

test("gold-reference veto fails closed before any paper-entry attempt", async () => {
 const source=await readFile(new URL("../services/scalping-worker/index.js",import.meta.url),"utf8");
 const start=source.indexOf('if(goldGuard.status!=="PASS")');
 const end=source.indexOf('const gate=evaluateMarketCandidate',start);
 const blocked=source.slice(start,end);
 assert.match(blocked,/state\.lastMarketIntelligence=\{decision:"NO_TRADE",direction:"WAIT",executionAuthorized:false,goldReference:goldGuard/);
 assert.match(blocked,/state\.lastEntryReason=/);
 assert.match(blocked,/return;/);
 assert.doesNotMatch(blocked,/saveSignal|openScalpingPaperPosition/);
 assert.match(source,/getXausGoldReference\(\)/);
 assert.match(source,/compareGoldReference\(/);
});

test("Deriv API-derived market quotes and signals are refreshed with a 24-hour expiry and feed reads filter expired rows",async()=>{
 const worker=await readFile(new URL("../services/scalping-worker/index.js",import.meta.url),"utf8");
 const feed=await readFile(new URL("../handlers/bots/demo/scalping-feed.js",import.meta.url),"utf8");
 const migration=await readFile(new URL("../supabase/migrations/202612030003_deriv_api_cache_retention.sql",import.meta.url),"utf8");
 assert.equal((worker.match(/expires_at:new Date\(Date\.now\(\)\+24\*60\*60\*1000\)\.toISOString\(\)/g)||[]).length,2);
 assert.equal((feed.match(/\.gt\("expires_at",new Date\(\)\.toISOString\(\)\)/g)||[]).length,2);
 assert.match(migration,/coalesce\(received_at,quote_as_of,updated_at,now\(\)\) \+ interval '24 hours'/);
 assert.match(migration,/coalesce\(created_at,signal_as_of,now\(\)\) \+ interval '24 hours'/);
 assert.match(migration,/cron\.schedule\(/);
 assert.match(migration,/prune_expired_deriv_api_cache/);
});
