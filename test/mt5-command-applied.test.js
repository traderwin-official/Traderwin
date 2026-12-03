import test from "node:test";
import assert from "node:assert/strict";
import { createMt5CommandStore } from "../services/mt5-bridge/command-store.js";

const commandId = "22222222-2222-4222-8222-222222222222";
const accountRef = "12345678-1234-4234-8234-123456789012";
const key = "service-role-test-token";

function response(data) {
  return { ok: true, status: 200, text: async () => JSON.stringify(data) };
}

test("command store accepts APPLIED only as a distinct broker-confirmable terminal outcome", async () => {
  const evidence = {
    terminalStatus: "CONFIRMED",
    botState: "RUNNING",
    brokerConfirmed: true,
    brokerOrderId: "987654321",
    brokerDealTickets: ["501"],
    filledVolume: 0.02,
    averageFillPrice: 2350.25
  };
  const brokerSnapshot = {
    accountRef, accountMode: "DEMO", timestamp: new Date().toISOString(), positions: [],
    recentDeals: [{ ticket: "501", orderTicket: "987654321", positionId: "8001", entryType: 0, magic: 62026001, volume: 0.02, price: 2350.25 }]
  };
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test",
    serviceRoleKey: key,
    fetchImpl: async (url, options) => {
      if (options.method === "GET") return response([{ command_type: "PLACE_MARKET_ORDER" }]);
      const body = JSON.parse(options.body);
      assert.equal(body.p_outcome, "APPLIED");
      assert.deepEqual(body.p_evidence, evidence);
      return response({
        id: commandId, account_ref: accountRef, account_mode: "DEMO",
        state: "APPLIED", terminal_event_id: "terminal-applied-event-0001"
      });
    }
  });
  const result = await store.acknowledgeCommand({
    accountRef, commandId, eventId: "terminal-applied-event-0001",
    outcome: "APPLIED", commandType: "PLACE_MARKET_ORDER", evidence, brokerSnapshot
  });
  assert.equal(result.state, "APPLIED");
  assert.equal(result.eventId, "terminal-applied-event-0001");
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
  }), /failed account\/state validation/);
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
