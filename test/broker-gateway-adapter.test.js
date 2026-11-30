import test from "node:test";
import assert from "node:assert/strict";
import { createBrokerGatewayAdapter } from "../lib/broker-gateway-adapter.js";
import { createForexBrokerAdapterRegistryFromEnv } from "../lib/forex-broker-registry.js";

const token = "server-side-broker-gateway-token-long-enough";
const userId = "11111111-1111-4111-8111-111111111111";

test("API/FIX gateway discovery sends authenticated identity in a private POST body", async () => {
  for (const transport of ["API", "FIX"]) {
    let captured;
    const adapter = createBrokerGatewayAdapter({
      brokerCode: transport === "API" ? "BROKER_API" : "BROKER_FIX",
      transport, baseUrl: "https://gateway.example.test", apiToken: token,
      fetchImpl: async (url, options) => {
        captured = { url, options };
        return { ok: true, status: 200, json: async () => ({
          broker: transport === "API" ? "BROKER_API" : "BROKER_FIX", userId,
          accounts: [{ accountRef: "demo-1", accountMode: "DEMO", serverName: "Broker-Demo", currency: "USD", connected: true }]
        }) };
      }
    });
    const accounts = await adapter.discoverAccounts({ userId, accountMode: "DEMO" });
    assert.equal(accounts[0].accountRef, "demo-1");
    assert.equal(captured.url, "https://gateway.example.test/v1/accounts");
    assert.equal(captured.options.method, "POST");
    assert.equal(captured.options.redirect, "error");
    assert.deepEqual(JSON.parse(captured.options.body), { userId, accountMode: "DEMO" });
    assert.equal(captured.options.headers.Authorization, "Bearer " + token);
  }
});

test("API/FIX gateway discovery rejects cross-user and duplicate account responses", async () => {
  const adapter = createBrokerGatewayAdapter({
    brokerCode: "BROKER_API", transport: "API", baseUrl: "https://gateway.example.test", apiToken: token,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({
      broker: "BROKER_API", userId: "22222222-2222-4222-8222-222222222222", accounts: []
    }) })
  });
  await assert.rejects(() => adapter.discoverAccounts({ userId, accountMode: "DEMO" }), /response identity/);
  const duplicate = createBrokerGatewayAdapter({
    brokerCode: "BROKER_API", transport: "API", baseUrl: "https://gateway.example.test", apiToken: token,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({
      broker: "BROKER_API", userId, accounts: [
        { accountRef: "demo-1", accountMode: "DEMO", serverName: "Demo", currency: "USD", connected: true },
        { accountRef: "demo-1", accountMode: "DEMO", serverName: "Demo", currency: "USD", connected: true }
      ]
    }) })
  });
  await assert.rejects(() => duplicate.discoverAccounts({ userId, accountMode: "DEMO" }), /unverified or duplicate/);
});

test("gateway portfolio snapshots are scoped and DEMO/REAL close paths fail closed by default", async () => {
  const now = Date.now();
  const snapshot = {
    source: "broker-gateway", asOf: new Date(now).toISOString(), maxAgeMs: 5000,
    positions: [{
      userId, accountMode: "DEMO", broker: "BROKER_API", accountRef: "demo-1",
      id: "position-1", source: "BOT", status: "OPEN", profitUsd: 2.5, profitCurrency: "USD"
    }]
  };
  const adapter = createBrokerGatewayAdapter({
    brokerCode: "BROKER_API", transport: "API", baseUrl: "https://gateway.example.test", apiToken: token,
    now: () => now,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => snapshot })
  });
  const scope = { userId, broker: "BROKER_API", accountRef: "demo-1", accountMode: "DEMO" };
  assert.equal((await adapter.loadSnapshot(scope)).positions.length, 1);
  await assert.rejects(() => adapter.closePosition(snapshot.positions[0], {
    scope, idempotencyKey: "close-1"
  }), /DEMO closes are disabled/);
  await assert.rejects(() => adapter.loadSnapshot({ ...scope, accountRef: "other" }), /rejected/);
});

test("gateway close rejects unknown modes and malformed position identity before network access", async () => {
  let requests = 0;
  const adapter = createBrokerGatewayAdapter({
    brokerCode: "BROKER_API", transport: "API", baseUrl: "https://gateway.example.test", apiToken: token,
    allowDemoClose: true, allowRealClose: true,
    fetchImpl: async () => {
      requests++;
      return { ok: true, status: 200, json: async () => ({ closed: true }) };
    }
  });
  const validPosition = {
    userId, accountMode: "DEMO", broker: "BROKER_API", accountRef: "acct-1",
    id: "position-1", source: "BOT"
  };
  const scope = { userId, broker: "BROKER_API", accountRef: "acct-1", accountMode: "DEMO" };
  await assert.rejects(() => adapter.closePosition({ ...validPosition, accountMode: "PAPER_PLUS" }, {
    scope: { ...scope, accountMode: "PAPER_PLUS" }, idempotencyKey: "close-invalid-mode"
  }), /close scope or position identity is invalid/);
  await assert.rejects(() => adapter.closePosition({ ...validPosition, source: "UNTRUSTED" }, {
    scope, idempotencyKey: "close-invalid-source"
  }), /close scope or position identity is invalid/);
  await assert.rejects(() => adapter.closePosition({ ...validPosition, status: "CLOSED" }, {
    scope, idempotencyKey: "close-already-closed"
  }), /close scope or position identity is invalid/);
  await assert.rejects(() => adapter.closePosition({ ...validPosition, userId: "not-a-uuid" }, {
    scope: { ...scope, userId: "not-a-uuid" }, idempotencyKey: "close-invalid-user"
  }), /close scope or position identity is invalid/);
  assert.equal(requests, 0);
});

test("gateway rejects credential-bearing, query-string and fragment base URLs", () => {
  for (const baseUrl of [
    "https://user:password@gateway.example.test",
    "https://gateway.example.test?token=leak",
    "https://gateway.example.test#fragment"
  ]) {
    assert.throws(() => createBrokerGatewayAdapter({
      brokerCode: "BROKER_API", transport: "API", baseUrl, apiToken: token
    }), /clean HTTPS URL/);
  }
});

test("server registry provisions only explicitly configured API and FIX gateways", () => {
  const env = {
    BROKER_GATEWAY_CODES: "ALPHA_API,BETA_FIX",
    ALPHA_API_GATEWAY_TRANSPORT: "API",
    ALPHA_API_GATEWAY_URL: "https://alpha.example.test",
    ALPHA_API_GATEWAY_API_TOKEN: token,
    BETA_FIX_GATEWAY_TRANSPORT: "FIX",
    BETA_FIX_GATEWAY_URL: "https://beta.example.test",
    BETA_FIX_GATEWAY_API_TOKEN: token
  };
  const registry = createForexBrokerAdapterRegistryFromEnv({ env });
  assert.deepEqual(registry.list(), ["ALPHA_API", "BETA_FIX"]);
  assert.equal(registry.get("ALPHA_API").transport, "API");
  assert.equal(registry.get("BETA_FIX").transport, "FIX");
  assert.throws(() => createForexBrokerAdapterRegistryFromEnv({
    env: { BROKER_GATEWAY_CODES: "MISSING_API", MISSING_API_GATEWAY_TRANSPORT: "API" }
  }), /valid broker gateway URL|HTTPS, a server-side token/);
});

test("REAL gateway close requires server gate, fresh account authorization and per-action confirmation", async () => {
  const now = Date.now();
  const position = {
    userId, accountMode: "REAL", broker: "BROKER_API", accountRef: "real-1",
    id: "position-9", source: "MANUAL", status: "OPEN"
  };
  const scope = { userId, broker: "BROKER_API", accountRef: "real-1", accountMode: "REAL" };
  const authorization = {
    userId, broker: "BROKER_API", accountRef: "real-1",
    expiresAt: new Date(now + 60_000).toISOString()
  };
  const adapter = createBrokerGatewayAdapter({
    brokerCode: "BROKER_API", transport: "API", baseUrl: "https://gateway.example.test",
    apiToken: token, allowRealClose: true, now: () => now,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ closed: true, status: "CLOSED" }) })
  });
  await assert.rejects(() => adapter.closePosition(position, {
    scope, idempotencyKey: "real-close-1", realAuthorization: authorization
  }), /per-action confirmation/);
  await assert.rejects(() => adapter.closePosition(position, {
    scope, idempotencyKey: "real-close-1", realAuthorization: authorization,
    liveActionConfirmed: true, killSwitchActive: true
  }), /per-action confirmation/);
  await assert.rejects(() => adapter.closePosition(position, {
    scope, idempotencyKey: "real-close-1", realAuthorization: authorization,
    liveActionConfirmed: true
  }), /per-action confirmation/);
  const result = await adapter.closePosition(position, {
    scope, idempotencyKey: "real-close-1", realAuthorization: authorization,
    liveActionConfirmed: true, killSwitchActive: false
  });
  assert.equal(result.closed, true);
});
