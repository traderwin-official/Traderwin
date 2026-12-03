import test from "node:test";
import assert from "node:assert/strict";
import { createMt5CommandStore } from "../services/mt5-bridge/command-store.js";
import { hashMt5TerminalToken } from "../lib/mt5-terminal-pairing.js";

const accountRef = "12345678-1234-4234-8234-123456789012";
const commandId = "11111111-1111-4111-8111-111111111111";
const token = "service-role-test-token";
const nowMs = 1_800_000_000_000;

function response(data, ok = true, status = 200) {
  return { ok, status, text: async () => JSON.stringify(data) };
}

test("MT5 command store requires HTTPS and server-side credentials", () => {
  assert.throws(() => createMt5CommandStore({ supabaseUrl: "http://example.test", serviceRoleKey: token }), /HTTPS/);
  assert.throws(() => createMt5CommandStore({ supabaseUrl: "https://db.example.test" }), /requires/);
});

test("MT5 heartbeat persists only an exact pre-provisioned account binding", async () => {
  const calls = [];
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test",
    serviceRoleKey: token,
    now: () => nowMs,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (options.method === "GET") return response([{
        account_ref: accountRef, user_id: "user-1", account_mode: "DEMO",
        broker_login: "12345678", broker_server: "Broker-Demo",
        broker_company: "Example Broker", connection_status: "PENDING"
      }]);
      return response([{
        account_ref: accountRef, account_mode: "DEMO",
        connection_status: "CONNECTED"
      }]);
    }
  });
  const result = await store.verifyAndTouchBinding({
    accountRef, accountMode: "DEMO", login: "12345678",
    server: "Broker-Demo", company: "Example Broker",
    terminalConnected: true, brokerConnected: true,
    timestamp: new Date(nowMs).toISOString()
  });
  assert.deepEqual(result, { accountRef, accountMode: "DEMO" });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.headers.apikey, token);
  assert.equal(calls[0].options.headers.Authorization, "Bearer " + token);
  assert.equal(calls[1].options.method, "PATCH");
  const patchUrl = new URL(calls[1].url);
  assert.equal(patchUrl.searchParams.get("broker_login"), "eq.12345678");
  assert.equal(patchUrl.searchParams.get("broker_server"), "eq.Broker-Demo");
  assert.equal(patchUrl.searchParams.get("connection_status"), "not.eq.REVOKED");
  assert.equal(JSON.parse(calls[1].options.body).connection_status, "CONNECTED");
});

test("MT5 heartbeat refuses a mismatched login, server or account mode before touching binding", async () => {
  for (const overrides of [
    { login: "87654321" },
    { server: "Other-Server" },
    { accountMode: "REAL" }
  ]) {
    let calls = 0;
    const store = createMt5CommandStore({
      supabaseUrl: "https://db.example.test", serviceRoleKey: token,
      fetchImpl: async () => {
        calls++;
        return response([{
          account_ref: accountRef, user_id: "user-1", account_mode: "DEMO",
          broker_login: "12345678", broker_server: "Broker-Demo",
          broker_company: "Example Broker"
        }]);
      }
    });
    await assert.rejects(() => store.verifyAndTouchBinding({
      accountRef, accountMode: "DEMO", login: "12345678",
      server: "Broker-Demo", company: "Example Broker",
      terminalConnected: true, brokerConnected: true,
      timestamp: new Date(nowMs).toISOString(), ...overrides
    }), /IDENTITY_MISMATCH/);
    assert.equal(calls, 1);
  }
});

test("MT5 command store returns only fresh DEMO commands bound to the requested terminal", async () => {
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test", serviceRoleKey: token,
    now: () => nowMs,
    fetchImpl: async (url, options) => {
      assert.match(String(url), /rpc\/mt5_claim_execution_commands$/);
      assert.equal(options.method, "POST");
      assert.deepEqual(JSON.parse(options.body), { p_account_ref: accountRef, p_limit: 5 });
      return response([{
        id: commandId, account_ref: accountRef, account_mode: "DEMO",
        command_type: "STOP_BOT", idempotency_key: "idempotency-key-0001",
        payload: { reason: "user-request" }, state: "DELIVERED",
        expires_at: new Date(nowMs + 30_000).toISOString(), delivery_attempts: 1
      }]);
    }
  });
  const commands = await store.claimCommands(accountRef);
  assert.equal(commands.length, 1);
  assert.equal(commands[0].id, commandId);
  assert.equal(commands[0].commandType, "STOP_BOT");
  assert.equal(commands[0].accountMode, "DEMO");
});

test("MT5 command store rejects expired, REAL and cross-account queue rows", async () => {
  const badRows = [
    { id: commandId, account_ref: accountRef, account_mode: "REAL", command_type: "STOP_BOT",
      idempotency_key: "idempotency-key-0001", payload: {}, state: "DELIVERED",
      expires_at: new Date(nowMs + 30_000).toISOString() },
    { id: commandId, account_ref: "other-account-0001", account_mode: "DEMO", command_type: "STOP_BOT",
      idempotency_key: "idempotency-key-0001", payload: {}, state: "DELIVERED",
      expires_at: new Date(nowMs + 30_000).toISOString() },
    { id: commandId, account_ref: accountRef, account_mode: "DEMO", command_type: "STOP_BOT",
      idempotency_key: "idempotency-key-0001", payload: {}, state: "DELIVERED",
      expires_at: new Date(nowMs - 1).toISOString() },
    { id: commandId, account_ref: accountRef, account_mode: "DEMO", command_type: "PLACE_MARKET_ORDER",
      idempotency_key: "idempotency-key-0001", payload: {}, state: "DELIVERED",
      expires_at: new Date(nowMs + 30_000).toISOString() }
  ];
  for (const row of badRows) {
    const store = createMt5CommandStore({
      supabaseUrl: "https://db.example.test", serviceRoleKey: token, now: () => nowMs,
      fetchImpl: async () => response([row])
    });
    await assert.rejects(() => store.claimCommands(accountRef), /invalid, expired, duplicated or cross-account/);
  }
});

test("MT5 command acknowledgements validate account identity and are sent as an idempotent RPC event", async () => {
  let request;
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test", serviceRoleKey: token,
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return response({
        id: commandId, account_ref: accountRef, account_mode: "DEMO",
        state: "ACKNOWLEDGED", terminal_event_id: "event-terminal-0001"
      });
    }
  });
  const result = await store.acknowledgeCommand({
    accountRef, commandId, eventId: "event-terminal-0001",
    outcome: "RECEIVED", evidence: { terminalBuild: "1.0" }
  });
  assert.deepEqual(result, {
    id: commandId, accountRef, state: "ACKNOWLEDGED", eventId: "event-terminal-0001"
  });
  assert.match(request.url, /rpc\/mt5_ack_execution_command$/);
  assert.deepEqual(JSON.parse(request.options.body), {
    p_account_ref: accountRef, p_command_id: commandId,
    p_event_id: "event-terminal-0001", p_outcome: "RECEIVED",
    p_evidence: { terminalBuild: "1.0" }
  });
});

test("MT5 command acknowledgements reject malformed event IDs and non-DEMO RPC results", async () => {
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test", serviceRoleKey: token,
    fetchImpl: async () => response({
      id: commandId, account_ref: accountRef, account_mode: "REAL",
      state: "ACKNOWLEDGED", terminal_event_id: "event-terminal-0001"
    })
  });
  await assert.rejects(() => store.acknowledgeCommand({
    accountRef, commandId, eventId: "short", outcome: "RECEIVED"
  }), /Invalid MT5 terminal acknowledgement/);
  await assert.rejects(() => store.acknowledgeCommand({
    accountRef, commandId, eventId: "event-terminal-0001", outcome: "RECEIVED"
  }), /failed account\/state validation/);
});


test("MT5 revoked terminal bindings cannot be reactivated by a fresh heartbeat", async () => {
  let patchCalled = false;
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test", serviceRoleKey: token,
    fetchImpl: async (_url, options) => {
      if (options.method === "PATCH") patchCalled = true;
      return response([{
        account_ref: accountRef, user_id: "user-1", account_mode: "DEMO",
        broker_login: "12345678", broker_server: "Broker-Demo",
        broker_company: "Example Broker", connection_status: "REVOKED"
      }]);
    }
  });
  await assert.rejects(() => store.verifyAndTouchBinding({
    accountRef, accountMode: "DEMO", login: "12345678",
    server: "Broker-Demo", company: "Example Broker",
    terminalConnected: true, brokerConnected: true,
    timestamp: new Date(nowMs).toISOString()
  }), /BINDING_REVOKED/);
  assert.equal(patchCalled, false);
});


test("MT5 multi-tenant authentication checks the per-account token hash in constant-time", async () => {
  const terminalToken = "terminal-token-for-account-074-0123456789";
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test", serviceRoleKey: token,
    fetchImpl: async () => response([{
      account_ref: accountRef, user_id: "user-1", account_mode: "DEMO",
      broker_login: "12345678", broker_server: "Broker-Demo",
      broker_company: "Example Broker", connection_status: "PENDING",
      terminal_token_hash: hashMt5TerminalToken(terminalToken)
    }])
  });
  const binding = await store.authenticateTerminal(accountRef, terminalToken);
  assert.deepEqual(binding, {
    accountRef, userId: "user-1", accountMode: "DEMO",
    brokerLogin: "12345678", brokerServer: "Broker-Demo",
    brokerCompany: "Example Broker", connectionStatus: "PENDING",
    terminalTokenHash: hashMt5TerminalToken(terminalToken)
  });
  await assert.rejects(() => store.authenticateTerminal(accountRef, terminalToken + "wrong"), /AUTH_INVALID/);
});

test("MT5 multi-tenant authentication rejects revoked or tokenless bindings", async () => {
  for (const binding of [
    { connection_status: "REVOKED", terminal_token_hash: null },
    { connection_status: "PENDING", terminal_token_hash: null }
  ]) {
    const store = createMt5CommandStore({
      supabaseUrl: "https://db.example.test", serviceRoleKey: token,
      fetchImpl: async () => response([{
        account_ref: accountRef, user_id: "user-1", account_mode: "DEMO",
        broker_login: "12345678", broker_server: "Broker-Demo",
        broker_company: "Example Broker", ...binding
      }])
    });
    await assert.rejects(() => store.authenticateTerminal(accountRef, "terminal-token-for-account-074-0123456789"), /REVOKED/);
  }
});

test("MT5 multi-tenant heartbeat touch is fenced to exact account mode, login, server and non-revoked state", async () => {
  let request;
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test", serviceRoleKey: token,
    now: () => nowMs,
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return response([{
        account_ref: accountRef, account_mode: "DEMO",
        connection_status: "CONNECTED"
      }]);
    }
  });
  await store.touchAuthenticatedBinding({
    accountRef, userId: "user-1", accountMode: "DEMO",
    brokerLogin: "12345678", brokerServer: "Broker-Demo",
    brokerCompany: "Example Broker", connectionStatus: "PENDING",
    terminalTokenHash: hashMt5TerminalToken("terminal-token-for-account-074-0123456789")
  }, {
    accountRef, accountMode: "DEMO", login: "12345678",
    server: "Broker-Demo", company: "Example Broker",
    terminalConnected: true, brokerConnected: true,
    timestamp: new Date(nowMs).toISOString()
  });
  const patchUrl = new URL(request.url);
  assert.equal(patchUrl.searchParams.get("account_ref"), "eq." + accountRef);
  assert.equal(patchUrl.searchParams.get("broker_login"), "eq.12345678");
  assert.equal(patchUrl.searchParams.get("broker_server"), "eq.Broker-Demo");
  assert.equal(patchUrl.searchParams.get("connection_status"), "not.eq.REVOKED");
  assert.equal(patchUrl.searchParams.get("terminal_token_hash"), "eq." + hashMt5TerminalToken("terminal-token-for-account-074-0123456789"));
  assert.equal(JSON.parse(request.options.body).terminal_token_last_used_at, new Date(nowMs).toISOString());
});

test("MT5 command store accepts APPLIED only as a distinct terminal-confirmed state", async () => {
  let request;
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test", serviceRoleKey: token,
    fetchImpl: async (url, options) => {
      if (options.method === "GET") return response([{ command_type: "START_BOT" }]);
      request = { url: String(url), options };
      return response({
        id: commandId, account_ref: accountRef, account_mode: "DEMO",
        state: "APPLIED", terminal_event_id: "event-applied-000001"
      });
    }
  });
  const result = await store.acknowledgeCommand({
    accountRef, commandId, eventId: "event-applied-000001",
    outcome: "APPLIED", commandType: "START_BOT",
    evidence: { botState: "RUNNING", terminalStatus: "CONFIRMED" }
  });
  assert.equal(result.state, "APPLIED");
  assert.equal(JSON.parse(request.options.body).p_outcome, "APPLIED");
  assert.deepEqual(JSON.parse(request.options.body).p_evidence, {
    botState: "RUNNING", terminalStatus: "CONFIRMED"
  });
});

test("MT5 APPLIED acknowledgement requires terminal confirmation and a recognized bot state before RPC", async () => {
  let calls = 0;
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test", serviceRoleKey: token,
    fetchImpl: async (_url, options) => {
      if (options.method === "GET") return response([{ command_type: "START_BOT" }]);
      calls++; return response({});
    }
  });
  for (const evidence of [
    {},
    { botState: "RUNNING" },
    { terminalStatus: "UNCONFIRMED", botState: "RUNNING" },
    { terminalStatus: "CONFIRMED", botState: "STARTING" }
  ]) {
    await assert.rejects(() => store.acknowledgeCommand({
      accountRef, commandId, eventId: "event-applied-000001",
      outcome: "APPLIED", commandType: "START_BOT", evidence
    }), /command-specific terminal and broker evidence/);
  }
  assert.equal(calls, 0);
});

test("MT5 command store refuses unknown acknowledgement outcomes before RPC", async () => {
  let calls = 0;
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test", serviceRoleKey: token,
    fetchImpl: async () => { calls++; return response({}); }
  });
  await assert.rejects(() => store.acknowledgeCommand({
    accountRef, commandId, eventId: "event-applied-000001",
    outcome: "APPLIED_NOW", evidence: {}
  }), /Invalid MT5 terminal acknowledgement/);
  assert.equal(calls, 0);
});


test("MT5 command claim rejects duplicate IDs, duplicate idempotency keys and invalid delivery attempts", async () => {
  const validRow = {
    id: commandId, account_ref: accountRef, account_mode: "DEMO",
    command_type: "STOP_BOT", idempotency_key: "idempotency-key-0001",
    payload: {}, state: "DELIVERED",
    expires_at: new Date(nowMs + 30_000).toISOString(), delivery_attempts: 1
  };
  const invalidBatches = [
    [{ ...validRow }, { ...validRow, id: "22222222-2222-4222-8222-222222222222" }],
    [{ ...validRow }, { ...validRow, idempotency_key: "idempotency-key-0002" }],
    [{ ...validRow, delivery_attempts: 0 }],
    [{ ...validRow, delivery_attempts: 1.5 }],
    [{ ...validRow, idempotency_key: "x".repeat(129) }],
    [{ ...validRow, payload: { data: "x".repeat(8193) } }],
    [{ ...validRow, expires_at: new Date(nowMs + 60_001).toISOString() }]
  ];
  for (const rows of invalidBatches) {
    const store = createMt5CommandStore({
      supabaseUrl: "https://db.example.test", serviceRoleKey: token,
      now: () => nowMs, fetchImpl: async () => response(rows)
    });
    await assert.rejects(
      () => store.claimCommands(accountRef),
      /invalid, expired, duplicated or cross-account/
    );
  }
});


test("MT5 command claim rejects a server response exceeding the hard ten-command batch cap", async () => {
  const row = {
    id: commandId, account_ref: accountRef, account_mode: "DEMO",
    command_type: "STOP_BOT", idempotency_key: "idempotency-key-0001",
    payload: {}, state: "DELIVERED",
    expires_at: new Date(nowMs + 30_000).toISOString(), delivery_attempts: 1
  };
  const rows = Array.from({ length: 11 }, (_, index) => ({
    ...row,
    id: String(index + 1).padStart(8, "0") + "-1111-4111-8111-111111111111",
    idempotency_key: "idempotency-key-" + String(index).padStart(4, "0")
  }));
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test", serviceRoleKey: token,
    now: () => nowMs, fetchImpl: async () => response(rows)
  });
  await assert.rejects(
    () => store.claimCommands(accountRef),
    /exceeded the delivery batch limit/
  );
});

test("MT5 command claim accepts only integer batch limits from one through ten", async () => {
  let calls = 0;
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test", serviceRoleKey: token,
    fetchImpl: async (_url, options) => {
      calls++;
      assert.equal(JSON.parse(options.body).p_limit, 10);
      return response([]);
    }
  });
  for (const invalid of [0, -1, 1.5, 11, "5", NaN, Infinity]) {
    await assert.rejects(
      () => store.claimCommands(accountRef, invalid),
      /limit must be an integer between 1 and 10/
    );
  }
  assert.equal(calls, 0);
  assert.deepEqual(await store.claimCommands(accountRef, 10), []);
  assert.equal(calls, 1);
});


test("MT5 APPLIED order acknowledgements require broker-confirmed order, protection and close evidence", async () => {
  const asOf = new Date(nowMs).toISOString();
  const cases = [
    ["PLACE_MARKET_ORDER", {
      terminalStatus: "CONFIRMED", brokerConfirmed: true,
      brokerOrderId: "9001", brokerDealTickets: ["501"],
      filledVolume: 0.02, averageFillPrice: 2350.25
    }, {
      accountRef, accountMode: "DEMO", timestamp: asOf, positions: [],
      recentDeals: [{ ticket: "501", orderTicket: "9001", positionId: "8001", entryType: 0, magic: 62026001, volume: 0.02, price: 2350.25 }]
    }],
    ["MODIFY_PROTECTION", {
      terminalStatus: "CONFIRMED", brokerConfirmed: true,
      positionTicket: "8001", positionIdentifier: "8101", direction: "BUY", entryPrice: 2350,
      confirmedStopLoss: 2360, confirmedTakeProfit: 2370
    }, {
      accountRef, accountMode: "DEMO", timestamp: asOf,
      positions: [{ ticket: "8001", positionIdentifier: "8101", direction: "BUY", entryPrice: 2350, volume: 0.02, magic: 62026001, stopLoss: 2360, takeProfit: 2370 }], recentDeals: []
    }],
    ["CLOSE_POSITION", {
      terminalStatus: "CONFIRMED", brokerConfirmed: true,
      positionTicket: "8001", positionIdentifier: "8001", brokerDealTickets: ["601"],
      closedVolume: 0.02, remainingVolume: 0
    }, {
      accountRef, accountMode: "DEMO", timestamp: asOf, positions: [],
      recentDeals: [{ ticket: "601", orderTicket: "9101", positionId: "8001", entryType: 1, magic: 62026001, volume: 0.02, price: 2340 }]
    }]
  ];
  for (const [commandType, evidence, brokerSnapshot] of cases) {
    let request;
    const store = createMt5CommandStore({
      supabaseUrl: "https://db.example.test", serviceRoleKey: token, now: () => nowMs,
      fetchImpl: async (url, options) => {
        if (options.method === "GET") return response([{ command_type: commandType }]);
        request = { url: String(url), options };
        return response({
          id: commandId, account_ref: accountRef, account_mode: "DEMO",
          state: "APPLIED", terminal_event_id: "event-applied-000001"
        });
      }
    });
    const result = await store.acknowledgeCommand({
      accountRef, commandId, eventId: "event-applied-000001",
      outcome: "APPLIED", commandType, evidence, brokerSnapshot
    });
    assert.equal(result.state, "APPLIED");
    assert.equal(JSON.parse(request.options.body).p_evidence.brokerConfirmed, true);
  }
});

test("MT5 order APPLIED acknowledgements reject missing broker confirmation and invalid fill/protection/close evidence before RPC", async () => {
  let calls = 0;
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test", serviceRoleKey: token,
    fetchImpl: async (_url, options) => {
      if (options.method === "GET") {
        const commandType = "PLACE_MARKET_ORDER";
        return response([{ command_type: commandType }]);
      }
      calls++; return response({});
    }
  });
  const invalid = [
    ["PLACE_MARKET_ORDER", {
      terminalStatus: "CONFIRMED", brokerConfirmed: false,
      brokerOrderId: "order-1", filledVolume: 0.01, averageFillPrice: 2350
    }],
    ["PLACE_MARKET_ORDER", {
      terminalStatus: "CONFIRMED", brokerConfirmed: true,
      brokerOrderId: "order-1", filledVolume: 0, averageFillPrice: 2350
    }],
    ["MODIFY_PROTECTION", {
      terminalStatus: "CONFIRMED", brokerConfirmed: true,
      positionTicket: "position-1", confirmedStopLoss: 0, confirmedTakeProfit: 2370
    }],
    ["CLOSE_POSITION", {
      terminalStatus: "CONFIRMED", brokerConfirmed: true,
      positionTicket: "position-1", closedVolume: 0, remainingVolume: 0
    }],
    ["CLOSE_POSITION", {
      terminalStatus: "CONFIRMED", brokerConfirmed: true,
      positionTicket: "position-1", closedVolume: 0.01, remainingVolume: -1
    }]
  ];
  for (const [commandType, evidence] of invalid) {
    await assert.rejects(() => store.acknowledgeCommand({
      accountRef, commandId, eventId: "event-applied-000001",
      outcome: "APPLIED", commandType, evidence
    }), /command-specific terminal and broker evidence/);
  }
  await assert.rejects(() => store.acknowledgeCommand({
    accountRef, commandId, eventId: "event-applied-000001",
    outcome: "APPLIED", commandType: "PLACE_MARKET_ORDER",
    evidence: { terminalStatus: "CONFIRMED", brokerConfirmed: true }
  }), /command-specific terminal and broker evidence/);
  assert.equal(calls, 0);
});


test("MT5 APPLIED command type is taken from the private ledger, not terminal-supplied claims", async () => {
  let rpcCalls = 0;
  const store = createMt5CommandStore({
    supabaseUrl: "https://db.example.test", serviceRoleKey: token,
    fetchImpl: async (_url, options) => {
      if (options.method === "GET") return response([{ command_type: "START_BOT" }]);
      rpcCalls++;
      return response({});
    }
  });
  await assert.rejects(() => store.acknowledgeCommand({
    accountRef, commandId, eventId: "event-applied-000001",
    outcome: "APPLIED", commandType: "PLACE_MARKET_ORDER",
    evidence: {
      terminalStatus: "CONFIRMED", brokerConfirmed: true,
      brokerOrderId: "broker-order-123", filledVolume: 0.02, averageFillPrice: 2350.25
    }
  }), /command-specific terminal and broker evidence/);
  assert.equal(rpcCalls, 0);
});
