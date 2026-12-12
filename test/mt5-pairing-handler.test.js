import test from "node:test";
import assert from "node:assert/strict";
import { createMt5PairingHandler } from "../handlers/mt5/pairing.js";
import { hashMt5TerminalToken } from "../lib/mt5-terminal-pairing.js";

const USER_ID = "00000000-0000-4000-8000-000000000076";
const ACCOUNT_REF = "11111111-1111-4111-8111-111111111176";

function makeResponse() {
  return {
    headers: {}, statusCode: 200, body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; }
  };
}

function makeClient({ existing = null } = {}) {
  const calls = [];
  const client = {
    auth: {
      getUser: async token => ({
        data: { user: token === "valid-user-token" ? { id: USER_ID } : null },
        error: token === "valid-user-token" ? null : new Error("invalid token")
      })
    },
    from(table) {
      const builder = {
        operation: null, values: null, filters: [],
        select(columns) { calls.push({ type: "select", table, columns }); return this; },
        eq(column, value) { this.filters.push([column, value]); return this; },
        update(values) { this.operation = "update"; this.values = values; calls.push({ type: "update", table, values }); return this; },
        insert(values) { this.operation = "insert"; this.values = values; calls.push({ type: "insert", table, values }); return this; },
        async maybeSingle() {
          if (this.operation === "update") return { data: { account_ref: ACCOUNT_REF }, error: null };
          return { data: existing, error: null };
        },
        async single() { return ({
          data: {
            account_ref: this.values.account_ref,
            account_mode: this.values.account_mode,
            broker_login: this.values.broker_login,
            broker_server: this.values.broker_server,
            connection_status: this.values.connection_status
          },
          error: null
        }); }
      };
      return builder;
    }
  };
  return { client, calls };
}

test("MT5 pairing requires a signed-in user and configured HTTPS bridge before creating a binding", async () => {
  const fake = makeClient();
  const handler = createMt5PairingHandler({
    createClientImpl: () => fake.client,
    env: { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "service-role", MT5_MULTI_TENANT_BRIDGE_ENABLED: "true", MT5_BRIDGE_PUBLIC_URL: "" }
  });
  const res = makeResponse();
  await handler({
    method: "POST", headers: { authorization: "Bearer valid-user-token" },
    body: { brokerLogin: "12345678", brokerServer: "Broker-Demo" }
  }, res);
  assert.equal(res.statusCode, 503);
  assert.match(res.body.error, /bridge is not deployed/);
  assert.equal(fake.calls.length, 0);
});

test("MT5 pairing returns the terminal token once and persists only its hash", async () => {
  const fake = makeClient();
  const handler = createMt5PairingHandler({
    createClientImpl: () => fake.client,
    env: {
      SUPABASE_URL: "https://db.example.test",
      SUPABASE_SERVICE_ROLE_KEY: "service-role",
      MT5_BRIDGE_PUBLIC_URL: "https://mt5-bridge.example.test",
      MT5_MULTI_TENANT_BRIDGE_ENABLED: "true"
    },
    now: () => new Date("2026-12-02T12:00:00.000Z")
  });
  const res = makeResponse();
  await handler({
    method: "POST", headers: { authorization: "Bearer valid-user-token" },
    body: { accountMode: "DEMO", brokerLogin: "12345678", brokerServer: "Broker-Demo" }
  }, res);
  assert.equal(res.statusCode, 201);
  assert.match(res.body.accountRef, /^[0-9a-f-]{36}$/i);
  assert.equal(res.body.accountMode, "DEMO");
  assert.equal(res.body.bridgeUrl, "https://mt5-bridge.example.test");
  assert.equal(res.body.passwordRequired, false);
  assert.equal(res.body.tokenShownOnce, true);
  assert.equal(res.body.orderSubmissionEnabled, false);
  const insert = fake.calls.find(call => call.type === "insert");
  assert.ok(insert);
  assert.equal(insert.values.account_ref, res.body.accountRef);
  assert.equal(insert.values.user_id, USER_ID);
  assert.equal(insert.values.account_mode, "DEMO");
  assert.equal(insert.values.broker_login, "12345678");
  assert.equal(insert.values.broker_server, "Broker-Demo");
  assert.equal(insert.values.connection_status, "PENDING");
  assert.equal(insert.values.terminal_token_hash, hashMt5TerminalToken(res.body.terminalToken));
  assert.equal("terminal_token" in insert.values, false);
  assert.equal("password" in insert.values, false);
  assert.equal(res.headers["Cache-Control"], "no-store, max-age=0");
});

test("MT5 pairing refuses to silently replace an existing active terminal binding", async () => {
  const fake = makeClient({ existing: { account_ref: ACCOUNT_REF, connection_status: "CONNECTED" } });
  const handler = createMt5PairingHandler({
    createClientImpl: () => fake.client,
    env: {
      SUPABASE_URL: "https://db.example.test",
      SUPABASE_SERVICE_ROLE_KEY: "service-role",
      MT5_BRIDGE_PUBLIC_URL: "https://mt5-bridge.example.test",
      MT5_MULTI_TENANT_BRIDGE_ENABLED: "true"
    }
  });
  const res = makeResponse();
  await handler({
    method: "POST", headers: { authorization: "Bearer valid-user-token" },
    body: { accountMode: "DEMO", brokerLogin: "12345678", brokerServer: "Broker-Demo" }
  }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(fake.calls.some(call => call.type === "insert" || call.type === "update"), false);
});

test("MT5 pairing revocation is scoped to the authenticated owner and clears the token hash", async () => {
  const fake = makeClient();
  const handler = createMt5PairingHandler({
    createClientImpl: () => fake.client,
    env: { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "service-role" }
  });
  const res = makeResponse();
  await handler({
    method: "POST", headers: { authorization: "Bearer valid-user-token" },
    body: { action: "REVOKE", accountRef: ACCOUNT_REF }
  }, res);
  assert.equal(res.statusCode, 200);
  const update = fake.calls.find(call => call.type === "update");
  assert.ok(update);
  assert.equal(update.values.connection_status, "REVOKED");
  assert.equal(update.values.terminal_token_hash, null);
  assert.equal(update.values.last_heartbeat_at, null);
});

test("MT5 pairing endpoint refuses REAL credentials even when the bridge is configured", async () => {
  const fake = makeClient();
  const handler = createMt5PairingHandler({
    createClientImpl: () => fake.client,
    env: {
      SUPABASE_URL: "https://db.example.test",
      SUPABASE_SERVICE_ROLE_KEY: "service-role",
      MT5_BRIDGE_PUBLIC_URL: "https://mt5-bridge.example.test",
      MT5_MULTI_TENANT_BRIDGE_ENABLED: "true"
    }
  });
  const res = makeResponse();
  await handler({
    method: "POST", headers: { authorization: "Bearer valid-user-token" },
    body: { accountMode: "REAL", brokerLogin: "12345678", brokerServer: "Broker-Live" }
  }, res);
  assert.equal(res.statusCode, 403);
  assert.match(res.body.error, /REAL MT5 pairing is locked/);
  assert.equal(fake.calls.length, 0, "REAL requests must be rejected before any binding lookup or mutation");
});

test("MT5 pairing rejects unauthenticated callers and unsupported methods", async () => {
  const fake = makeClient();
  const handler = createMt5PairingHandler({
    createClientImpl: () => fake.client,
    env: { SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "service-role" }
  });
  const unauthorized = makeResponse();
  await handler({ method: "POST", headers: {}, body: {} }, unauthorized);
  assert.equal(unauthorized.statusCode, 401);
  const method = makeResponse();
  await handler({ method: "GET", headers: {} }, method);
  assert.equal(method.statusCode, 405);
  assert.equal(method.headers.Allow, "POST");
});


test("MT5 pairing cannot be activated by configuring a URL without the multi-tenant bridge feature gate", async () => {
  const fake = makeClient();
  const handler = createMt5PairingHandler({
    createClientImpl: () => fake.client,
    env: {
      SUPABASE_URL: "https://db.example.test",
      SUPABASE_SERVICE_ROLE_KEY: "service-role",
      MT5_BRIDGE_PUBLIC_URL: "https://mt5-bridge.example.test",
      MT5_MULTI_TENANT_BRIDGE_ENABLED: "false"
    }
  });
  const res = makeResponse();
  await handler({
    method: "POST", headers: { authorization: "Bearer valid-user-token" },
    body: { accountMode: "DEMO", brokerLogin: "12345678", brokerServer: "Broker-Demo" }
  }, res);
  assert.equal(res.statusCode, 503);
  assert.match(res.body.error, /multi-tenant MT5 bridge is not enabled/);
  assert.equal(fake.calls.length, 0);
});
