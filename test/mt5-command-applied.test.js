import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createMt5CommandStore } from "../services/mt5-bridge/command-store.js";

const commandId = "22222222-2222-4222-8222-222222222222";
const accountRef = "12345678-1234-4234-8234-123456789012";
const key = "service-role-test-token";

function response(data) {
  return { ok: true, status: 200, text: async () => JSON.stringify(data) };
}

test("command store refuses order APPLIED until broker executor is enabled", async () => {
  let rpcCalls = 0;
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test",
    serviceRoleKey: key,
    fetchImpl: async (url, options) => {
      if (options.method === "GET") return response([{ command_type: "PLACE_MARKET_ORDER" }]);
      rpcCalls++;
      return response({});
    }
  });
  await assert.rejects(() => store.acknowledgeCommand({
    accountRef, commandId, eventId: "terminal-applied-event-0001",
    outcome: "APPLIED", evidence: {
      terminalStatus: "CONFIRMED", brokerConfirmed: true,
      brokerOrderId: "987654321", brokerDealTickets: ["501"],
      filledVolume: 0.02, averageFillPrice: 2350.25
    }
  }), /not enabled for this command type/);
  assert.equal(rpcCalls, 0);
});

test("command store still distinguishes RECEIVED from APPLIED", async () => {
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test",
    serviceRoleKey: key,
    fetchImpl: async () => response({
      id: commandId, account_ref: accountRef, account_mode: "DEMO",
      state: "ACKNOWLEDGED", terminal_event_id: "terminal-received-event-0001"
    })
  });
  const result = await store.acknowledgeCommand({
    accountRef, commandId, eventId: "terminal-received-event-0001",
    outcome: "RECEIVED", evidence: { terminalBuild: "1.0" }
  });
  assert.equal(result.state, "ACKNOWLEDGED");
  assert.notEqual(result.state, "APPLIED");
});

test("command store rejects REAL or unexpected APPLIED RPC results", async () => {
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test",
    serviceRoleKey: key,
    fetchImpl: async (_url, options) => options.method === "GET"
      ? response([{ command_type: "PLACE_MARKET_ORDER" }])
      : response({
      id: commandId, account_ref: accountRef, account_mode: "REAL",
      state: "APPLIED", terminal_event_id: "terminal-applied-event-0001"
    })
  });
  const brokerSnapshot = {
    accountRef, accountMode: "DEMO", timestamp: new Date().toISOString(), positions: [],
    recentDeals: [{ ticket: "501", orderTicket: "987654321", positionId: "8001", entryType: 0, magic: 62026001, volume: 0.02, price: 2350.25 }]
  };
  await assert.rejects(() => store.acknowledgeCommand({
    accountRef, commandId, eventId: "terminal-applied-event-0001",
    outcome: "APPLIED", commandType: "PLACE_MARKET_ORDER",
    evidence: { terminalStatus: "CONFIRMED", brokerConfirmed: true, brokerOrderId: "987654321", brokerDealTickets: ["501"], filledVolume: 0.02, averageFillPrice: 2350.25 },
    brokerSnapshot
  }), /not enabled for this command type/);
});

test("command store rejects malformed APPLIED event payloads before calling the database", async () => {
  let calls = 0;
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test",
    serviceRoleKey: key,
    fetchImpl: async () => { calls++; return response([]); }
  });
  await assert.rejects(() => store.acknowledgeCommand({
    accountRef, commandId, eventId: "short",
    outcome: "APPLIED", evidence: {}
  }), /Invalid MT5 terminal acknowledgement/);
  assert.equal(calls, 0);
});


test("database APPLIED policy permits only the implemented STOP_BOT control", async () => {
  const sql = await readFile(
    "supabase/migrations/202612020007_mt5_applied_command_evidence.sql",
    "utf8"
  );
  const appliedBlock = sql.slice(sql.indexOf("if p_outcome = 'APPLIED' then"), sql.indexOf("v_state := case p_outcome"))
    .replace(/^ *--.*$/gm, "");
  assert.match(appliedBlock, /if v_command\.command_type = 'STOP_BOT' then/);
  assert.match(appliedBlock, /v_evidence->>'terminalStatus' = 'CONFIRMED'/);
  assert.match(appliedBlock, /v_evidence->>'botState' = 'STOPPED'/);
  assert.doesNotMatch(appliedBlock, /START_BOT|PLACE_MARKET_ORDER|MODIFY_PROTECTION|CLOSE_POSITION/);
});

test("latest database policy requires STOP pending-order cancellation evidence",async()=>{
 const sql=await readFile("supabase/migrations/202612040002_mt5_stop_requires_pending_cancellation_evidence.sql","utf8");
 assert.match(sql,/v_evidence->>'terminalStatus' = 'CONFIRMED'/i);
 assert.match(sql,/v_evidence->>'botState' = 'STOPPED'/i);
 assert.match(sql,/v_evidence->>'pendingOrdersCancelled' = 'true'/i);
});

test("CI applies the STOP cancellation-evidence migration after the runner lease migration",async()=>{
 const workflow=await readFile(".github/workflows/traderwin-checks.yml","utf8");
 const lease=workflow.indexOf("202612040001_mt5_demo_scalping_runner_leases.sql");
 const stop=workflow.indexOf("202612040002_mt5_stop_requires_pending_cancellation_evidence.sql");
 assert.ok(lease>=0 && stop>lease);
});

test("MT5 EA emits cancellation proof only after verified STOP completion",async()=>{
 const ea=await readFile("mt5/Experts/YoungTigerBridge.mq5","utf8");
 assert.match(ea,/const bool pendingOrdersCancelled=false/);
 assert.match(ea,/"STOPPED",true\)/);
 assert.match(ea,/bool pendingOrdersCancelled=CancelBotPendingOrders\(\)/);
 assert.match(ea,/!persisted \|\| !pendingOrdersCancelled/);
 assert.match(ea,/"STOPPED"\|\+"\|"\+cancellationFlag/);
});
