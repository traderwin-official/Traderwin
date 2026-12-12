import test from "node:test";
import assert from "node:assert/strict";
import { createMt5ControlHandler } from "../handlers/mt5/control.js";

const accountRef = "12345678-1234-4234-8234-123456789012";
const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const now = new Date("2026-12-02T15:00:00.000Z");

function response() {
  const result = { statusCode: null, body: null, headers: {}, setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; } };
  return result;
}

function makeDb({ binding = true, bindingStatus = "CONNECTED", bindingHeartbeatAt = now.toISOString(), existing = null, insertError = null, raceExisting = null } = {}) {
  const inserted = [];
  const calls = [];
  let commandLookups = 0;
  function query(table) {
    const q = { table, filters: [], selected: null, payload: null };
    const chain = {
      select(columns) { q.selected = columns; return chain; },
      eq(key, value) { q.filters.push(["eq", key, value]); return chain; },
      gte(key, value) { q.filters.push(["gte", key, value]); return chain; },
      lte(key, value) { q.filters.push(["lte", key, value]); return chain; },
      maybeSingle: async () => {
        calls.push(q);
        if (table === "mt5_terminal_bindings") {
          return { data: binding ? {
            account_ref: accountRef, user_id: userId, account_mode: "DEMO",
            connection_status: bindingStatus, last_heartbeat_at: bindingHeartbeatAt
          } : null, error: null };
        }
        if (table === "mt5_execution_commands") {
          commandLookups++;
          return { data: commandLookups === 1 ? existing : raceExisting, error: null };
        }
        return { data: null, error: null };
      },
      insert(payload) { q.payload = payload; inserted.push(payload); return chain; },
      single: async () => {
        calls.push(q);
        if (insertError) return { data: null, error: insertError };
        return { data: {
          id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          command_type: q.payload.command_type, state: "QUEUED",
          expires_at: q.payload.expires_at
        }, error: null };
      }
    };
    return chain;
  }
  return {
    db: { auth: { getUser: async () => ({ data: { user: { id: userId } }, error: null }) }, from: query },
    inserted, calls
  };
}

function request(overrides = {}) {
  return {
    method: "POST",
    headers: { authorization: "Bearer user-session-token", "idempotency-key": "ytfx-control-request-0001" },
    body: { accountRef, commandType: "STOP_BOT" },
    ...overrides
  };
}
const env = {
  MT5_COMMAND_API_ENABLED: "true",
  SUPABASE_URL: "https://db.example.test",
  SUPABASE_SERVICE_ROLE_KEY: "server-secret"
};

test("MT5 control API remains disabled unless explicitly enabled", async () => {
  const handler = createMt5ControlHandler({ env: { ...env, MT5_COMMAND_API_ENABLED: "false" } });
  const res = response();
  await handler(request(), res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error, "MT5_COMMAND_API_DISABLED");
});

test("MT5 control API requires authenticated user session", async () => {
  const handler = createMt5ControlHandler({ env });
  const res = response();
  await handler(request({ headers: {} }), res);
  assert.equal(res.statusCode, 401);
});

test("MT5 control API queues only user-owned fresh DEMO STOP commands", async () => {
  const mock = makeDb();
  const handler = createMt5ControlHandler({
    env, now: () => now,
    createClientImpl: () => mock.db
  });
  const res = response();
  await handler(request(), res);
  assert.equal(res.statusCode, 202);
  assert.equal(res.body.state, "QUEUED");
  assert.equal(res.body.applied, false);
  assert.equal(mock.inserted.length, 1);
  assert.equal(mock.inserted[0].account_ref, accountRef);
  assert.equal(mock.inserted[0].user_id, userId);
  assert.equal(mock.inserted[0].account_mode, "DEMO");
  assert.equal(mock.inserted[0].command_type, "STOP_BOT");
  assert.equal(Date.parse(mock.inserted[0].expires_at) - now.getTime(), 30_000);
});

test("MT5 control API refuses website START until a real broker order executor is available", async () => {
  const mock = makeDb();
  const handler = createMt5ControlHandler({ env, now: () => now, createClientImpl: () => mock.db });
  const res = response();
  await handler(request({ body: { accountRef, commandType: "START_BOT" } }), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error, "MT5_START_EXECUTOR_NOT_READY");
  assert.equal(mock.inserted.length, 0);
  assert.equal(mock.calls.length, 0, "START must be blocked before creating or looking up a command");
});

test("MT5 control API rejects disconnected terminals and invalid command types", async () => {
  const mock = makeDb({ binding: false });
  const handler = createMt5ControlHandler({ env, createClientImpl: () => mock.db });
  const disconnected = response();
  await handler(request(), disconnected);
  assert.equal(disconnected.statusCode, 409);
  assert.equal(mock.inserted.length, 0);

  const connectedMock = makeDb();
  const invalidHandler = createMt5ControlHandler({ env, createClientImpl: () => connectedMock.db });
  const invalid = response();
  await invalidHandler(request({ body: { accountRef, commandType: "PLACE_MARKET_ORDER" } }), invalid);
  assert.equal(invalid.statusCode, 400);
  assert.equal(connectedMock.inserted.length, 0);
});

test("MT5 control API replays an idempotent request without creating a second command", async () => {
  const existing = {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    command_type: "STOP_BOT", state: "APPLIED", expires_at: now.toISOString()
  };
  const mock = makeDb({ existing });
  const handler = createMt5ControlHandler({ env, now: () => now, createClientImpl: () => mock.db });
  const res = response();
  await handler(request({ body: { accountRef, commandType: "STOP_BOT" } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.duplicate, true);
  assert.equal(res.body.applied, true);
  assert.equal(mock.inserted.length, 0);
});

test("MT5 control API replays an existing idempotent request after the terminal disconnects", async () => {
  const existing = {
    id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    command_type: "STOP_BOT", state: "APPLIED", expires_at: now.toISOString()
  };
  const mock = makeDb({
    bindingStatus: "DISCONNECTED",
    bindingHeartbeatAt: new Date(now.getTime() - 60_000).toISOString(),
    existing
  });
  const handler = createMt5ControlHandler({ env, now: () => now, createClientImpl: () => mock.db });
  const res = response();
  await handler(request({ body: { accountRef, commandType: "STOP_BOT" } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.duplicate, true);
  assert.equal(res.body.applied, true);
  assert.equal(mock.inserted.length, 0);
});

test("MT5 control API rejects idempotency-key reuse for a different command", async () => {
  const mock = makeDb({ existing: {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    command_type: "START_BOT", state: "QUEUED"
  } });
  const handler = createMt5ControlHandler({ env, now: () => now, createClientImpl: () => mock.db });
  const res = response();
  await handler(request({ body: { accountRef, commandType: "STOP_BOT" } }), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error, "MT5_IDEMPOTENCY_KEY_CONFLICT");
});


test("MT5 control API resolves a concurrent idempotency insert race without duplicating the command", async () => {
  const mock = makeDb({
    insertError: { code: "23505" },
    raceExisting: {
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      command_type: "STOP_BOT", state: "QUEUED"
    }
  });
  const handler = createMt5ControlHandler({ env, now: () => now, createClientImpl: () => mock.db });
  const res = response();
  await handler(request(), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.duplicate, true);
  assert.equal(res.body.commandType, "STOP_BOT");
  assert.equal(mock.inserted.length, 1);
});


test("MT5 control API rejects future-dated terminal heartbeats before inserting a new command", async () => {
  const futureHeartbeat = new Date(now.getTime() + 1).toISOString();
  const mock = makeDb({ bindingHeartbeatAt: futureHeartbeat });
  const handler = createMt5ControlHandler({ env, now: () => now, createClientImpl: () => mock.db });
  const res = response();
  await handler(request(), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.error, "MT5_DEMO_TERMINAL_NOT_CONNECTED");
  assert.equal(mock.inserted.length, 0);
  assert.equal(mock.calls.some(call => call.table === "mt5_execution_commands"), true,
    "idempotency must be checked before deciding whether a new command can be queued");
  assert.equal(mock.inserted.length, 0);
});
