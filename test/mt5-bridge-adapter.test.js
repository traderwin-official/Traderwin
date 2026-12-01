import test from "node:test";
import assert from "node:assert/strict";
import { createMt5BridgeAdapter, createMt5BridgeAdapterFromEnv } from "../lib/mt5-bridge-adapter.js";

const scope = { userId: "user-1", accountMode: "DEMO", broker: "MT5", accountRef: "acct-7" };
const portfolio = {
  userId: "user-1",
  broker: "MT5",
  accountRef: "acct-7",
  accountMode: "DEMO",
  connected: true,
  quoteSource: "MT5_TERMINAL",
  asOf: new Date(1_000_000).toISOString(),
  maxQuoteAgeMs: 3000,
  emergency: {
    marketDataConnected: true,
    brokerConnected: true,
    killSwitchActive: false,
    brokerHeartbeatAsOf: new Date(1_000_000).toISOString(),
    maxBrokerHeartbeatAgeMs: 5000
  },
  positions: [{
    ticket: 12345,
    broker: "MT5",
    source: "MANUAL",
    valuationStatus: "VERIFIED",
    unrealizedProfitUsd: 25.5,
    accountRef: "acct-7",
    accountMode: "DEMO",
    symbol: "XAUUSD",
    direction: "BUY",
    volume: 0.1
  }]
};

function makeAdapter(payload = portfolio, onRequest = () => {}, adapterOptions = {}) {
  return createMt5BridgeAdapter({
    baseUrl: "https://mt5-bridge.example.test",
    apiToken: "server-side-test-token-long-enough",
    fetchImpl: async (url, requestOptions) => {
      onRequest(url, requestOptions);
      return { ok: true, status: 200, json: async () => payload };
    },
    now: () => 1_000_000,
    ...adapterOptions
  });
}

test("requires HTTPS and a server-side bridge token", () => {
  assert.throws(() => createMt5BridgeAdapter({
    baseUrl: "http://bridge.example.test", apiToken: "server-side-test-token-long-enough"
  }), TypeError);
  assert.throws(() => createMt5BridgeAdapter({
    baseUrl: "https://bridge.example.test", apiToken: "short"
  }), TypeError);
});

test("normalizes verified MT5 account positions and USD P&L", async () => {
  const adapter = makeAdapter();
  const snapshot = await adapter.loadSnapshot(scope);
  assert.equal(snapshot.positions[0].id, "12345");
  assert.equal(snapshot.positions[0].profitUsd, 25.5);
  assert.equal(snapshot.positions[0].broker, "MT5");
  assert.equal(snapshot.maxAgeMs, 3000);
  await assert.rejects(() => adapter.loadSnapshot({ ...scope, userId: "" }), /valid user, account reference/);
  await assert.rejects(() => adapter.loadSnapshot({ ...scope, accountRef: "" }), /valid user, account reference/);
});

test("rejects broker-mismatched and duplicate MT5 position tickets", async () => {
  await assert.rejects(() => makeAdapter({
    ...portfolio,
    positions: [{ ...portfolio.positions[0], broker: "OTHER_MT5" }]
  }).loadSnapshot(scope), /unverified identity/);
  await assert.rejects(() => makeAdapter({
    ...portfolio,
    positions: [portfolio.positions[0], { ...portfolio.positions[0] }]
  }).loadSnapshot(scope), /unverified identity/);
});

test("blocks mismatched account identity and unverified conversion", async () => {
  await assert.rejects(() => makeAdapter({ ...portfolio, accountRef: "other" }).loadSnapshot(scope));
  const unverified = {
    ...portfolio,
    positions: [{ ...portfolio.positions[0], valuationStatus: "UNAVAILABLE" }]
  };
  await assert.rejects(() => makeAdapter(unverified).loadSnapshot(scope));
});

test("sends idempotent close request to the correct MT5 account and ticket", async () => {
  let captured;
  const adapter = makeAdapter({ closed: true, status: "DONE", dealId: 88 }, (url, options) => {
    captured = { url, options };
  }, { allowDemoClose: true });
  const result = await adapter.closePosition({
    broker: "MT5", brokerPositionId: "12345", accountRef: "acct-7",
    accountMode: "DEMO", source: "MANUAL"
  }, { idempotencyKey: "protect:demo:mt5:12345", reason: "PORTFOLIO_PROFIT_GIVEBACK" });
  assert.equal(result.closed, true);
  assert.match(captured.url, /acct-7\/positions\/12345\/close$/);
  assert.equal(captured.options.headers["Idempotency-Key"], "protect:demo:mt5:12345");
  assert.equal(captured.options.headers.Authorization, "Bearer server-side-test-token-long-enough");
  assert.equal(JSON.parse(captured.options.body).expectedPositionSource, "MANUAL");
});

test("rejects REAL snapshots and stale or future-dated DEMO quotes", async () => {
  const adapter = makeAdapter();
  await assert.rejects(() => adapter.loadSnapshot({ ...scope, accountMode: "REAL" }), /REAL account monitoring requires enabled/);
  await assert.rejects(() => makeAdapter({ ...portfolio, asOf: new Date(990_000).toISOString() }).loadSnapshot(scope), /stale/);
  await assert.rejects(() => makeAdapter({ ...portfolio, asOf: new Date(1_000_001).toISOString() }).loadSnapshot(scope), /stale/);
});

test("MT5 DEMO closing is disabled unless explicitly enabled and can never close REAL positions", async () => {
  const adapter = makeAdapter({ closed: true, status: "DONE" });
  await assert.rejects(() => adapter.closePosition({
    broker: "MT5", brokerPositionId: "12345", accountRef: "acct-7",
    accountMode: "DEMO", source: "MANUAL"
  }, { idempotencyKey: "demo-close", reason: "TEST" }), /disabled/);

  const enabled = makeAdapter({ closed: true, status: "DONE" }, () => {}, { allowDemoClose: true });
  await assert.rejects(() => enabled.closePosition({
    broker: "MT5", brokerPositionId: "12345", accountRef: "acct-7",
    accountMode: "REAL", source: "MANUAL"
  }, { idempotencyKey: "real-close", reason: "TEST" }), /REAL close requires enabled server configuration/);
});

test("server environment config is optional but rejects partial MT5 credentials", () => {
  assert.equal(createMt5BridgeAdapterFromEnv({ env: {} }), null);
  assert.throws(() => createMt5BridgeAdapterFromEnv({
    env: { MT5_BRIDGE_URL: "https://bridge.example.test" }
  }), /incomplete/);
  const adapter = createMt5BridgeAdapterFromEnv({
    env: {
      MT5_BRIDGE_URL: "https://bridge.example.test",
      MT5_BRIDGE_API_TOKEN: "server-side-test-token-long-enough"
    }
  });
  assert.equal(adapter.broker, "MT5");
  const closeEnabled = createMt5BridgeAdapterFromEnv({
    env: {
      MT5_BRIDGE_URL: "https://bridge.example.test",
      MT5_BRIDGE_API_TOKEN: "server-side-test-token-long-enough",
      MT5_DEMO_CLOSE_ENABLED: "true"
    }
  });
  assert.equal(closeEnabled.broker, "MT5");
});

test("one MT5 terminal bridge can serve explicitly identified broker-specific MT5 adapters", async () => {
  const brokerScope = { ...scope, broker: "EXNESS_MT5" };
  const adapter = makeAdapter({ ...portfolio, broker: "EXNESS_MT5", positions: portfolio.positions.map(position => ({ ...position, broker: "EXNESS_MT5" })) }, () => {}, { brokerCode: "EXNESS_MT5" });
  const snapshot = await adapter.loadSnapshot(brokerScope);
  assert.equal(adapter.broker, "EXNESS_MT5");
  assert.equal(snapshot.positions[0].broker, "EXNESS_MT5");
  await assert.rejects(() => adapter.loadSnapshot(scope), /does not match/);
  assert.throws(() => createMt5BridgeAdapter({
    baseUrl: "https://bridge.example.test",
    apiToken: "server-side-test-token-long-enough",
    brokerCode: "FXPRO_MT4"
  }), TypeError);
});

test("MT5 bridge environment can select a normalized broker adapter code", () => {
  const adapter = createMt5BridgeAdapterFromEnv({
    env: {
      MT5_BRIDGE_URL: "https://bridge.example.test",
      MT5_BRIDGE_API_TOKEN: "server-side-test-token-long-enough",
      MT5_BRIDGE_BROKER_CODE: "JUSTMARKETS_MT5"
    }
  });
  assert.equal(adapter.broker, "JUSTMARKETS_MT5");
});

test("caps bridge-reported heartbeat tolerance at the server-configured maximum", async () => {
  const permissiveBridge = {
    ...portfolio,
    emergency: {
      ...portfolio.emergency,
      brokerHeartbeatAsOf: new Date(990_000).toISOString(),
      maxBrokerHeartbeatAgeMs: 60_000
    }
  };
  await assert.rejects(
    () => makeAdapter(permissiveBridge).loadSnapshot(scope),
    /emergency state or broker heartbeat/
  );
});

test("rejects missing, malformed or stale MT5 emergency heartbeat state", async () => {
  const missing = { ...portfolio, emergency: { marketDataConnected: true } };
  await assert.rejects(() => makeAdapter(missing).loadSnapshot(scope), /emergency state or broker heartbeat/);

  const stale = {
    ...portfolio,
    emergency: {
      ...portfolio.emergency,
      brokerHeartbeatAsOf: new Date(900_000).toISOString(),
      maxBrokerHeartbeatAgeMs: 5000
    }
  };
  await assert.rejects(() => makeAdapter(stale).loadSnapshot(scope), /emergency state or broker heartbeat/);

  const future = {
    ...portfolio,
    emergency: {
      ...portfolio.emergency,
      brokerHeartbeatAsOf: new Date(1_000_001).toISOString()
    }
  };
  await assert.rejects(() => makeAdapter(future).loadSnapshot(scope), /emergency state or broker heartbeat/);
});


test("applies only an exact verified broker/server symbol mapping", async () => {
  const { createBrokerInstrumentMapper } = await import("../lib/broker-instrument-mapping.js");
  const instrumentMapper = createBrokerInstrumentMapper([{
    broker: "EXNESS_MT5", server: "Exness-MT5Trial",
    canonicalSymbol: "XAUUSD", brokerSymbol: "XAUUSDm", verified: true,
    metadata: {
      contractSize: 100, baseCurrency: "XAU", quoteCurrency: "USD",
      digits: 2, tickSize: 0.01, minVolume: 0.01, volumeStep: 0.01
    }
  }]);
  const mappedPortfolio = {
    ...portfolio,
    broker: "EXNESS_MT5",
    positions: [{ ...portfolio.positions[0], broker: "EXNESS_MT5", symbol: "XAUUSDm", canonicalSymbol: "XAUUSD" }]
  };
  const adapter = makeAdapter(mappedPortfolio, () => {}, {
    brokerCode: "EXNESS_MT5", instrumentMapper, serverName: "Exness-MT5Trial"
  });
  const result = await adapter.loadSnapshot({ ...scope, broker: "EXNESS_MT5" });
  assert.equal(result.positions[0].symbol, "XAUUSD");
  assert.equal(result.positions[0].brokerSymbol, "XAUUSDm");
  assert.equal(result.positions[0].instrumentMetadata.contractSize, 100);

  const wrongSymbol = makeAdapter({
    ...mappedPortfolio,
    positions: [{ ...mappedPortfolio.positions[0], symbol: "GOLD" }]
  }, () => {}, {
    brokerCode: "EXNESS_MT5", instrumentMapper, serverName: "Exness-MT5Trial"
  });
  await assert.rejects(
    () => wrongSymbol.loadSnapshot({ ...scope, broker: "EXNESS_MT5" }),
    /no exact verified broker\/server instrument mapping/
  );
});


const realScope = { ...scope, accountMode: "REAL", accountRef: "live-7" };
const realAuthorization = {
  enabled: true, userConfirmed: true, connectionVerified: true,
  userId: "user-1", broker: "MT5", accountRef: "live-7",
  authorizedAt: new Date(1_000_000).toISOString(),
  expiresAt: new Date(1_600_000).toISOString()
};
const realPortfolio = {
  ...portfolio, broker: "MT5", accountMode: "REAL", accountRef: "live-7",
  positions: [{
    ...portfolio.positions[0], accountMode: "REAL", accountRef: "live-7",
    liveValuationVerified: true
  }]
};

test("REAL MT5 monitoring requires opt-in config, fresh authorization and verified live valuation", async () => {
  const disabled = makeAdapter(realPortfolio);
  await assert.rejects(
    () => disabled.loadSnapshot(realScope, { realAuthorization }),
    /REAL account monitoring requires enabled/
  );
  const enabled = makeAdapter(realPortfolio, () => {}, { allowRealRead: true });
  const result = await enabled.loadSnapshot(realScope, { realAuthorization });
  assert.equal(result.positions[0].accountMode, "REAL");
  assert.equal(result.positions[0].profitUsd, 25.5);

  await assert.rejects(
    () => enabled.loadSnapshot(realScope),
    /fresh account-bound user authorization/
  );
  await assert.rejects(
    () => enabled.loadSnapshot(realScope, {
      realAuthorization: { ...realAuthorization, accountRef: "other-live-account" }
    }),
    /fresh account-bound user authorization/
  );
  await assert.rejects(
    () => makeAdapter({
      ...realPortfolio,
      positions: [{ ...realPortfolio.positions[0], liveValuationVerified: false }]
    }, () => {}, { allowRealRead: true }).loadSnapshot(realScope, { realAuthorization }),
    /unverified identity/
  );
});

test("REAL MT5 close requires config, short-lived authorization and explicit confirmation", async () => {
  let captured;
  const adapter = makeAdapter({ closed: true, status: "DONE" }, (url, options) => {
    captured = { url, options };
  }, { allowRealClose: true });
  const position = {
    broker: "MT5", brokerPositionId: "12345", accountRef: "live-7",
    accountMode: "REAL", source: "BOT"
  };
  const args = {
    idempotencyKey: "live:mt5:12345", reason: "RISK_GUARD",
    realAuthorization, scope: realScope
  };
  await assert.rejects(() => adapter.closePosition(position, args), /explicit live action confirmation/);
  await assert.rejects(() => adapter.closePosition(position, {
    ...args, liveActionConfirmed: true, killSwitchActive: true
  }), /kill switch is active/);
  const result = await adapter.closePosition(position, {
    ...args, liveActionConfirmed: true
  });
  assert.equal(result.closed, true);
  assert.equal(JSON.parse(captured.options.body).accountMode, "REAL");
  assert.equal(captured.options.headers["Idempotency-Key"], "live:mt5:12345");
});

test("discovers only authenticated-user MT5 accounts with verified identity metadata", async () => {
  const discovery = {
    broker: "EXNESS_MT5", userId: "11111111-1111-4111-8111-111111111111",
    accounts: [{ accountRef: "demo-7", accountMode: "DEMO", serverName: "Exness-MT5Trial", currency: "USD", connected: true }]
  };
  let capturedUrl, capturedOptions;
  const adapter = createMt5BridgeAdapter({
    baseUrl: "https://bridge.example.test", apiToken: "server-side-test-token-long-enough",
    brokerCode: "EXNESS_MT5", now: () => 1_000_000,
    fetchImpl: async (url, options) => { capturedUrl = url; capturedOptions = options; return { ok: true, status: 200, json: async () => discovery }; }
  });
  const accounts = await adapter.discoverAccounts({ userId: "11111111-1111-4111-8111-111111111111", accountMode: "DEMO" });
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].accountRef, "demo-7");
  assert.equal(capturedUrl, "https://bridge.example.test/v1/accounts");
 assert.equal(capturedOptions.method, "POST");
 assert.deepEqual(JSON.parse(capturedOptions.body), { userId: "11111111-1111-4111-8111-111111111111", accountMode: "DEMO" });
  await assert.rejects(() => adapter.discoverAccounts({ userId: "", accountMode: "DEMO" }), /authenticated user ID/);
  await assert.rejects(() => adapter.discoverAccounts({ userId: "11111111-1111-4111-8111-111111111111", accountMode: "LIVE" }), /authenticated user ID/);
  const mismatched = createMt5BridgeAdapter({
    baseUrl: "https://bridge.example.test", apiToken: "server-side-test-token-long-enough",
    brokerCode: "EXNESS_MT5",
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ...discovery, userId: "22222222-2222-4222-8222-222222222222" }) })
  });
  await assert.rejects(() => mismatched.discoverAccounts({ userId: "11111111-1111-4111-8111-111111111111", accountMode: "DEMO" }), /response identity/);
  const duplicate = createMt5BridgeAdapter({
    baseUrl: "https://bridge.example.test", apiToken: "server-side-test-token-long-enough",
    brokerCode: "EXNESS_MT5",
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ...discovery, accounts: [discovery.accounts[0], discovery.accounts[0]] }) })
  });
  await assert.rejects(() => duplicate.discoverAccounts({ userId: "11111111-1111-4111-8111-111111111111", accountMode: "DEMO" }), /unverified or duplicate/);
});


test("rejects MT5 portfolio responses bound to another user even when account and broker match", async () => {
  await assert.rejects(
    () => makeAdapter({ ...portfolio, userId: "another-user" }).loadSnapshot(scope),
    /account identity or connection status could not be verified/
  );
});
