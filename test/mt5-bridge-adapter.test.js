import test from "node:test";
import assert from "node:assert/strict";
import { createMt5BridgeAdapter, createMt5BridgeAdapterFromEnv, createMt5BridgeAdaptersFromEnv } from "../lib/mt5-bridge-adapter.js";

const scope = { userId: "user-1", accountMode: "DEMO", broker: "MT5", accountRef: "acct-7" };
const portfolio = {
  userId: "user-1",
  accountRef: "acct-7",
  accountMode: "DEMO",
  connected: true,
  quoteSource: "MT5_TERMINAL",
  asOf: new Date(1_000_000).toISOString(),
  maxQuoteAgeMs: 3000,
  emergency: {
    marketDataConnected: true,
    brokerConnected: true,
    killSwitchSupported: true,
    killSwitchActive: false,
    botEnabled: true,
    brokerHeartbeatAsOf: new Date(1_000_000).toISOString(),
    maxBrokerHeartbeatAgeMs: 5000
  },
  balance: 10000,
  equity: 10100,
  freeMargin: 9000,
  accountCurrency: "USD",
  positions: [{
    ticket: 12345,
    source: "MANUAL",
    valuationStatus: "VERIFIED",
    unrealizedProfitUsd: 25.5,
    accountRef: "acct-7",
    accountMode: "DEMO",
    symbol: "XAUUSD",
    direction: "BUY",
    volume: 0.1
  }],
  pendingOrders: [{
    ticket: 98765, source: "BOT", accountRef: "acct-7", accountMode: "DEMO",
    symbol: "XAUUSD", orderType: 2, volumeCurrent: 0.02, priceOpen: 2650,
    stopLoss: 2640, takeProfit: 2670, stopRiskAccountCurrency: 2, stopRiskStatus: "VERIFIED"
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
  const missingOwner = { ...scope, userId: "" };
  await assert.rejects(() => makeAdapter().loadSnapshot(missingOwner), /authenticated owner identity/);
  const adapter = makeAdapter();
  const snapshot = await adapter.loadSnapshot(scope);
  assert.equal(snapshot.userId, "user-1");
  assert.equal(snapshot.positions[0].id, "12345");
  assert.equal(snapshot.positions[0].profitUsd, 25.5);
  assert.equal(snapshot.positions[0].broker, "MT5");
  assert.equal(snapshot.pendingOrders[0].brokerOrderId, "98765");
  assert.equal(snapshot.pendingOrders[0].source, "BOT");
  assert.equal(snapshot.pendingOrders[0].volume, 0.02);
  assert.equal(snapshot.pendingOrders[0].stopRiskUsd, 2);
  assert.equal(snapshot.pendingOrders[0].stopRiskStatus, "VERIFIED");
  assert.equal(snapshot.balance, 10000);
  assert.equal(snapshot.equity, 10100);
  assert.equal(snapshot.freeMargin, 9000);
  assert.equal(snapshot.accountCurrency, "USD");
  assert.equal(snapshot.maxAgeMs, 3000);
});

test("legacy telemetry snapshots remain owner-unverified and cannot drive strategy admission", async () => {
  const { userId, ...legacyPayload } = portfolio;
  const snapshot = await makeAdapter(legacyPayload).loadSnapshot(scope);
  assert.equal(snapshot.userId, null);
});

test("fails closed when the bridge omits pending-order inventory", async () => {
  const { pendingOrders, ...incomplete } = portfolio;
  await assert.rejects(
    () => makeAdapter(incomplete).loadSnapshot(scope),
    /pending-order inventory is missing or invalid/
  );
});

test("rejects malformed or cross-account pending-order inventory", async () => {
  await assert.rejects(() => makeAdapter({
    ...portfolio,
    pendingOrders: [{
      ticket: 98765, source: "BOT", accountRef: "another-account", accountMode: "DEMO",
      symbol: "XAUUSD", orderType: 2, volumeCurrent: 0.02, priceOpen: 2650,
      stopLoss: 2640, takeProfit: 2670
    }]
  }).loadSnapshot(scope));
  await assert.rejects(() => makeAdapter({
    ...portfolio,
    pendingOrders: [{ ticket: 98765, source: "BOT", accountRef: "acct-7",
      accountMode: "DEMO", symbol: "XAUUSD", orderType: 2,
      volumeCurrent: -0.02, priceOpen: 2650, stopLoss: 2640, takeProfit: 2670 }]
  }).loadSnapshot(scope));
  await assert.rejects(() => makeAdapter({
    ...portfolio,
    pendingOrders: [{ ...portfolio.pendingOrders[0], orderType: 1 }]
  }).loadSnapshot(scope));
  await assert.rejects(() => makeAdapter({
    ...portfolio,
    pendingOrders: [{ ...portfolio.pendingOrders[0], stopLoss: "unknown" }]
  }).loadSnapshot(scope));
});

test("blocks mismatched account identity, owner identity and unverified conversion", async () => {
  await assert.rejects(() => makeAdapter({ ...portfolio, accountRef: "other" }).loadSnapshot(scope));
  await assert.rejects(() => makeAdapter({ ...portfolio, userId: "another-user" }).loadSnapshot(scope));
  const unverified = {
    ...portfolio,
    positions: [{ ...portfolio.positions[0], valuationStatus: "UNAVAILABLE" }]
  };
  await assert.rejects(() => makeAdapter(unverified).loadSnapshot(scope));
});

test("sends idempotent close request to the correct MT5 account and ticket", async () => {
  let captured;
  const adapter = makeAdapter({ closed: true, status: "DONE", dealId: 88, reconciliation: {
    status: "VERIFIED", accountRef: "acct-7", accountMode: "DEMO",
    positionTicket: "12345", dealId: "88"
  } }, (url, options) => {
    captured = { url, options };
  }, { allowDemoClose: true });
  const result = await adapter.closePosition({
    broker: "MT5", brokerPositionId: "12345", accountRef: "acct-7",
    accountMode: "DEMO", source: "MANUAL"
  }, { idempotencyKey: "protect:demo:mt5:12345", reason: "PORTFOLIO_PROFIT_GIVEBACK" });
  assert.equal(result.closed, true);
  assert.equal(result.status, "RECONCILED");
  assert.equal(result.brokerDealId, "88");
  assert.match(captured.url, /acct-7\/positions\/12345\/close$/);
  assert.equal(captured.options.headers["Idempotency-Key"], "protect:demo:mt5:12345");
  assert.equal(captured.options.headers.Authorization, "Bearer server-side-test-token-long-enough");
  assert.equal(JSON.parse(captured.options.body).expectedPositionSource, "MANUAL");
});

test("does not treat a successful HTTP close acknowledgement as broker-confirmed closure", async () => {
  const adapter = makeAdapter({ closed: true, status: "DONE", dealId: 88 }, () => {}, { allowDemoClose: true });
  const result = await adapter.closePosition({
    broker: "MT5", brokerPositionId: "12345", accountRef: "acct-7",
    accountMode: "DEMO", source: "MANUAL"
  }, { idempotencyKey: "close-unreconciled", reason: "TEST" });
  assert.equal(result.closed, false);
  assert.equal(result.status, "RECONCILIATION_REQUIRED");
  assert.equal(result.brokerDealId, null);
});

test("supports REAL read-only snapshots while rejecting stale or future-dated quotes", async () => {
  const realPortfolio = {
    ...portfolio,
    accountMode: "REAL",
    positions: portfolio.positions.map(position => ({ ...position, accountMode: "REAL" })),
    pendingOrders: portfolio.pendingOrders.map(order => ({ ...order, accountMode: "REAL" }))
  };
  const adapter = makeAdapter(realPortfolio);
  const realSnapshot = await adapter.loadSnapshot({ ...scope, accountMode: "REAL" });
  assert.equal(realSnapshot.accountMode, "REAL");
  assert.equal(realSnapshot.positions[0].accountMode, "REAL");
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
  }, { idempotencyKey: "real-close", reason: "TEST" }), /DEMO position/);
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

  const unknownKillSwitch = {
    ...portfolio,
    emergency: { ...portfolio.emergency, killSwitchActive: null }
  };
  await assert.rejects(() => makeAdapter(unknownKillSwitch).loadSnapshot(scope), /emergency state or broker heartbeat/);
});


test("prepares MT5 DEMO market intents from broker symbol rules and live quotes without submitting orders", async () => {
  const nowMs = 1_000_000;
  const symbolSpec = {
    symbol: "XAUUSD.a",
    digits: 2,
    point: 0.01,
    tradeTickSize: 0.01,
    tradeTickValue: 2,
    tradeTickValueLoss: 1,
    contractSize: 100,
    volumeMin: 0.01,
    volumeMax: 50,
    volumeStep: 0.01,
    stopsLevelPoints: 20,
    freezeLevelPoints: 10,
    tradeMode: "FULL"
  };
  const quote = {
    symbol: "XAUUSD.a",
    bid: 2350,
    ask: 2350.2,
    asOf: new Date(nowMs).toISOString(),
    tradeAllowed: true
  };
  const requests = [];
  const adapter = createMt5BridgeAdapter({
    baseUrl: "https://mt5-bridge.example.test",
    apiToken: "server-side-test-token-long-enough",
    now: () => nowMs,
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      const payload = url.endsWith("/specification") ? symbolSpec : quote;
      return { ok: true, status: 200, json: async () => payload };
    }
  });
  const intent = await adapter.prepareMarketOrder(scope, {
    symbol: "XAUUSD.a",
    side: "BUY",
    requestedVolume: 0.037,
    stopLoss: 2349.5,
    takeProfit: 2351
  });
  assert.equal(intent.broker, "MT5");
  assert.equal(intent.volume, 0.03);
  assert.equal(intent.accountRef, "acct-7");
  assert.equal(intent.accountMode, "DEMO");
  assert.equal(intent.executionAuthorized, false);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(item => item.options.method === "GET"));
  assert.ok(requests.some(item => item.url.endsWith("/symbols/XAUUSD.a/specification")));
  assert.ok(requests.some(item => item.url.endsWith("/symbols/XAUUSD.a/quote")));
});

test("MT5 market intent preflight blocks REAL mode and stale broker quotes", async () => {
  const nowMs = 1_000_000;
  const symbolSpec = {
    symbol: "XAUUSD.a",
    digits: 2,
    point: 0.01,
    tradeTickSize: 0.01,
    tradeTickValue: 2,
    tradeTickValueLoss: 1,
    contractSize: 100,
    volumeMin: 0.01,
    volumeMax: 50,
    volumeStep: 0.01,
    stopsLevelPoints: 20,
    freezeLevelPoints: 10,
    tradeMode: "FULL"
  };
  const staleQuote = {
    symbol: "XAUUSD.a",
    bid: 2350,
    ask: 2350.2,
    asOf: new Date(nowMs - 5000).toISOString(),
    tradeAllowed: true
  };
  const adapter = createMt5BridgeAdapter({
    baseUrl: "https://mt5-bridge.example.test",
    apiToken: "server-side-test-token-long-enough",
    now: () => nowMs,
    fetchImpl: async url => ({
      ok: true,
      status: 200,
      json: async () => url.endsWith("/specification") ? symbolSpec : staleQuote
    })
  });
  const order = {
    symbol: "XAUUSD.a", side: "BUY", requestedVolume: 0.1,
    stopLoss: 2349.5, takeProfit: 2351
  };
  await assert.rejects(
    () => adapter.prepareMarketOrder({ ...scope, accountMode: "REAL" }, order),
    /DEMO-only/
  );
  await assert.rejects(() => adapter.prepareMarketOrder(scope, order), /unavailable, stale/);
});


test("MT5 adapter exposes USD risk-budget sizing from broker tick value without submitting", async () => {
  const nowMs = 1_000_000;
  const symbolSpec = {
    symbol: "XAUUSD.a", digits: 2, point: 0.01,
    tradeTickSize: 0.01, tradeTickValue: 2,
    tradeTickValueLoss: 1, contractSize: 100,
    volumeMin: 0.01, volumeMax: 50, volumeStep: 0.01,
    stopsLevelPoints: 20, freezeLevelPoints: 10, tradeMode: "FULL",
    currencyBase: "XAU", currencyProfit: "USD", currencyMargin: "USD"
  };
  const quote = {
    symbol: "XAUUSD.a", bid: 2350, ask: 2350.2,
    asOf: new Date(nowMs).toISOString(), tradeAllowed: true
  };
  const requests = [];
  const adapter = createMt5BridgeAdapter({
    baseUrl: "https://mt5-bridge.example.test",
    apiToken: "server-side-test-token-long-enough",
    now: () => nowMs,
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return {
        ok: true, status: 200,
        json: async () => url.endsWith("/specification") ? symbolSpec : quote
      };
    }
  });
  const intent = await adapter.prepareMarketOrder(scope, {
    symbol: "XAUUSD.a", side: "BUY",
    riskBudgetAccountCurrency: 10, accountCurrency: "USD",
    stopLoss: 2349.5, takeProfit: 2351, riskBufferPct: 10
  });
  assert.equal(intent.volume, 0.12);
  assert.ok(intent.bufferedLossAccountCurrency <= 10);
  assert.equal(intent.executionAuthorized, false);
  assert.ok(requests.every(item => item.options.method === "GET"));
});


test("builds separate DEMO and REAL MT5 bridge adapters with distinct server-side tokens", () => {
  const adapters = createMt5BridgeAdaptersFromEnv({
    env: {
      MT5_DEMO_BRIDGE_URL: "https://demo-bridge.example.test",
      MT5_DEMO_BRIDGE_API_TOKEN: "demo-server-token-long-enough-123",
      MT5_REAL_BRIDGE_URL: "https://real-bridge.example.test",
      MT5_REAL_BRIDGE_API_TOKEN: "real-server-token-long-enough-456",
      MT5_DEMO_CLOSE_ENABLED: "true"
    }
  });
  assert.equal(adapters.DEMO.broker, "MT5");
  assert.equal(adapters.REAL.broker, "MT5");
  assert.throws(() => createMt5BridgeAdaptersFromEnv({
    env: {
      MT5_DEMO_BRIDGE_URL: "https://demo-bridge.example.test",
      MT5_REAL_BRIDGE_API_TOKEN: "real-server-token-long-enough-456"
    }
  }), /configuration is incomplete/);
});

test("legacy single MT5 bridge environment variables configure DEMO only", () => {
  const adapters = createMt5BridgeAdaptersFromEnv({
    env: {
      MT5_BRIDGE_URL: "https://demo-bridge.example.test",
      MT5_BRIDGE_API_TOKEN: "demo-server-token-long-enough-123"
    }
  });
  assert.equal(adapters.DEMO.broker, "MT5");
  assert.equal(adapters.REAL, undefined);
});


test("MT5 risk sizing uses loss-side tick value and refuses missing or zero loss-side valuation", async () => {
  const nowMs = 1_000_000;
  const symbolSpec = {
    symbol: "XAUUSD.a", digits: 2, point: 0.01,
    tradeTickSize: 0.01, tradeTickValue: 2, tradeTickValueLoss: 1,
    contractSize: 100, volumeMin: 0.01, volumeMax: 50, volumeStep: 0.01,
    stopsLevelPoints: 20, freezeLevelPoints: 10, tradeMode: "FULL"
  };
  const quote = {
    symbol: "XAUUSD.a", bid: 2350, ask: 2350.2,
    asOf: new Date(nowMs).toISOString(), tradeAllowed: true
  };
  const create = spec => createMt5BridgeAdapter({
    baseUrl: "https://mt5-bridge.example.test",
    apiToken: "server-side-test-token-long-enough",
    now: () => nowMs,
    fetchImpl: async url => ({
      ok: true, status: 200,
      json: async () => url.endsWith("/specification") ? spec : quote
    })
  });
  const order = {
    symbol: "XAUUSD.a", side: "BUY",
    riskBudgetAccountCurrency: 10, accountCurrency: "USD",
    stopLoss: 2349.5, takeProfit: 2351
  };
  const intent = await create(symbolSpec).prepareMarketOrder(scope, order);
  assert.equal(intent.volume, 0.12);
  const { tradeTickValueLoss, ...withoutLossValue } = symbolSpec;
  assert.equal(tradeTickValueLoss, 1);
  await assert.rejects(
    () => create(withoutLossValue).prepareMarketOrder(scope, order),
    /incomplete, invalid/
  );
  await assert.rejects(
    () => create({ ...symbolSpec, tradeTickValueLoss: 0 }).prepareMarketOrder(scope, order),
    /incomplete, invalid/
  );
});

test("loads strict broker-native MT5 DEMO scalping market data without submitting orders", async () => {
  const nowMs = 1_800_000_000_000;
  const makeCandles = (interval, count) => {
    const end = Math.floor(nowMs / (interval * 1000)) * interval - interval;
    return Array.from({ length: count }, (_, i) => {
      const epoch = end - (count - 1 - i) * interval;
      const price = 2300 + i * 0.01;
      return { epoch, open: price, high: price + 0.05, low: price - 0.05, close: price + 0.02 };
    });
  };
  const market = {
    source: "MT5", broker: "MT5", accountMode: "DEMO", accountRef: "550e8400-e29b-41d4-a716-446655440000",
    login: "12345678", server: "Broker-Demo", instrument: "XAUUSD.a",
    bid: 2350, ask: 2350.2, quoteAsOf: new Date(nowMs).toISOString(),
    receivedAt: new Date(nowMs).toISOString(),
    m1Candles: makeCandles(60,180), m5Candles: makeCandles(300,120),
    m15Candles: makeCandles(900,60), h1Candles: makeCandles(3600,40),
    h4Candles: makeCandles(14400,30)
  };
  let captured;
  const adapter = createMt5BridgeAdapter({
    baseUrl: "https://mt5-bridge.example.test",
    apiToken: "server-side-test-token-long-enough",
    now: () => nowMs,
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return { ok: true, status: 200, json: async () => market };
    }
  });
  const result = await adapter.loadScalpingMarketData({ ...scope, accountRef: "550e8400-e29b-41d4-a716-446655440000" }, "XAUUSD.a");
  assert.equal(result.tick.source, "MT5");
  assert.equal(result.tick.accountRef, "550e8400-e29b-41d4-a716-446655440000");
  assert.equal(result.candles.length, 180);
  assert.equal(result.trendCandles.length, 120);
  assert.equal(result.contextCandles.M15.length, 60);
  assert.equal(result.contextCandles.H1.length, 40);
  assert.equal(result.contextCandles.H4.length, 30);
  assert.match(captured.url, /550e8400-e29b-41d4-a716-446655440000\/symbols\/XAUUSD\.a\/market$/);
  assert.equal(captured.options.method, "GET");
  assert.equal(captured.options.headers.Authorization, "Bearer server-side-test-token-long-enough");
});
test("MT5 scalping market reader rejects REAL mode, identity mismatch, stale quotes and incomplete candles", async () => {
  const nowMs = 1_800_000_000_000;
  const makeCandles = (interval, count) => {
    const end = Math.floor(nowMs / (interval * 1000)) * interval - interval;
    return Array.from({ length: count }, (_, i) => {
      const epoch = end - (count - 1 - i) * interval;
      return { epoch, open: 2300, high: 2301, low: 2299, close: 2300.5 };
    });
  };
  const base = {
    source: "MT5", broker: "MT5", accountMode: "DEMO", accountRef: "550e8400-e29b-41d4-a716-446655440000",
    login: "12345678", server: "Broker-Demo", instrument: "XAUUSD.a",
    bid: 2350, ask: 2350.2, quoteAsOf: new Date(nowMs).toISOString(),
    receivedAt: new Date(nowMs).toISOString(),
    m1Candles: makeCandles(60,180), m5Candles: makeCandles(300,120),
    m15Candles: makeCandles(900,60), h1Candles: makeCandles(3600,40),
    h4Candles: makeCandles(14400,30)
  };
  const make = payload => createMt5BridgeAdapter({
    baseUrl: "https://mt5-bridge.example.test",
    apiToken: "server-side-test-token-long-enough",
    now: () => nowMs,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => payload })
  });
  await assert.rejects(() => make(base).loadScalpingMarketData({ ...scope, accountRef: "550e8400-e29b-41d4-a716-446655440000", accountMode: "REAL" }, "XAUUSD.a"), /DEMO-only/);
  await assert.rejects(() => make({ ...base, accountRef: "other" }).loadScalpingMarketData({ ...scope, accountRef: "550e8400-e29b-41d4-a716-446655440000" }, "XAUUSD.a"), /identity is invalid/);
  await assert.rejects(() => make({ ...base, quoteAsOf: new Date(nowMs - 5000).toISOString() }).loadScalpingMarketData({ ...scope, accountRef: "550e8400-e29b-41d4-a716-446655440000" }, "XAUUSD.a"), /stale/);
  const broken = { ...base, m1Candles: base.m1Candles.map((row, i) => i === 20 ? { ...row, epoch: row.epoch + 60 } : row) };
  await assert.rejects(() => make(broken).loadScalpingMarketData({ ...scope, accountRef: "550e8400-e29b-41d4-a716-446655440000" }, "XAUUSD.a"), /incomplete, malformed or non-contiguous/);
});

test("prepares a tick-aligned risk-capped scalping intent from a fresh MT5 DEMO quote", async () => {
  const nowMs = 1_000_000;
  const symbolSpec = {
    symbol: "XAUUSD.a", digits: 2, point: 0.01, tradeTickSize: 0.01,
    tradeTickValue: 2, tradeTickValueLoss: 1, contractSize: 100,
    volumeMin: 0.01, volumeMax: 50, volumeStep: 0.01,
    stopsLevelPoints: 20, freezeLevelPoints: 10, tradeMode: "FULL"
  };
  const quote = {
    symbol: "XAUUSD.a", bid: 2350, ask: 2350.2,
    asOf: new Date(nowMs).toISOString(), tradeAllowed: true
  };
  const adapter = createMt5BridgeAdapter({
    baseUrl: "https://mt5-bridge.example.test",
    apiToken: "server-side-test-token-long-enough",
    now: () => nowMs,
    fetchImpl: async url => ({
      ok: true, status: 200,
      json: async () => url.endsWith("/specification") ? symbolSpec : quote
    })
  });
  const intent = await adapter.prepareScalpingMarketOrder(scope, {
    symbol: "XAUUSD.a", side: "BUY",
    stopLoss: 2349.507, takeProfit: 2352.003,
    requestedVolume: 0.01, riskBudgetAccountCurrency: 25, accountCurrency: "USD"
  });
  assert.equal(intent.stopLoss, 2349.5);
  assert.equal(intent.takeProfit, 2352.01);
  assert.ok(intent.bufferedLossAccountCurrency <= 25);
  assert.ok(intent.rewardRisk >= 1.5 && intent.rewardRisk <= 3);
  assert.equal(intent.executionAuthorized, false);
  assert.equal(intent.accountMode, "DEMO");
  assert.equal(intent.volume, 0.01, "the optional explicit volume remains capped by the risk budget");
  const automatic = await adapter.prepareScalpingMarketOrder(scope, {
    symbol: "XAUUSD.a", side: "BUY",
    stopLoss: 2349.5, takeProfit: 2352.01,
    riskBudgetAccountCurrency: 25, accountCurrency: "USD"
  });
  assert.equal(automatic.volume, 0.32, "automatic mode sizes from tick value and the risk budget");
  assert.ok(automatic.bufferedLossAccountCurrency <= 25);
  await assert.rejects(() => adapter.prepareScalpingMarketOrder(scope, {
    symbol: "XAUUSD.a", side: "BUY",
    stopLoss: 2349.5, takeProfit: 2352.01,
    requestedVolume: 1, riskBudgetAccountCurrency: 25, accountCurrency: "USD"
  }), /exceeds the 0.25% account risk budget/);
  await assert.rejects(() => adapter.prepareScalpingMarketOrder(scope, {
    symbol: "XAUUSD.a", side: "BUY",
    stopLoss: 2349.5, takeProfit: 2352.01,
    requestedVolume: 0.015, riskBudgetAccountCurrency: 25, accountCurrency: "USD"
  }), /exact volume step/);
});


test("rejects non-numeric or out-of-range MT5 broker tickets in portfolio inventory", async () => {
  for (const ticket of ["abc123", "0", "123456789012345678901"]) {
    await assert.rejects(() => makeAdapter({
      ...portfolio,
      positions: [{ ...portfolio.positions[0], ticket }]
    }).loadSnapshot(scope));
    await assert.rejects(() => makeAdapter({
      ...portfolio,
      pendingOrders: [{ ...portfolio.pendingOrders[0], ticket }]
    }).loadSnapshot(scope));
  }
});

test("DEMO close adapter refuses a non-numeric broker position ticket", async () => {
  const adapter = makeAdapter({ closed: true, status: "DONE" }, () => {}, { allowDemoClose: true });
  await assert.rejects(() => adapter.closePosition({
    broker: "MT5", brokerPositionId: "db-row-12345", accountRef: "acct-7",
    accountMode: "DEMO", source: "BOT"
  }, { idempotencyKey: "close:invalid:ticket", reason: "ACCOUNT_PROTECTION_TRIGGERED" }),
  /validated MT5 DEMO position/);
});


test("rejects duplicate broker position or pending-order tickets in a snapshot", async () => {
  await assert.rejects(() => makeAdapter({
    ...portfolio,
    positions: [portfolio.positions[0], { ...portfolio.positions[0] }]
  }).loadSnapshot(scope));
  await assert.rejects(() => makeAdapter({
    ...portfolio,
    pendingOrders: [portfolio.pendingOrders[0], { ...portfolio.pendingOrders[0] }]
  }).loadSnapshot(scope));
});

test("normalizes broker-calculated stop risk for bot positions", async () => {
  const botPosition = {
    ticket: 12346, source: "BOT", valuationStatus: "VERIFIED",
    unrealizedProfitUsd: -3, accountRef: "acct-7", accountMode: "DEMO",
    symbol: "XAUUSD", direction: "BUY", volume: 0.02,
    entryPrice: 2650, stopLoss: 2640, takeProfit: 2670,
    stopRiskAccountCurrency: 18.5, stopRiskStatus: "VERIFIED"
  };
  const snapshot = await makeAdapter({ ...portfolio, positions: [botPosition] }).loadSnapshot(scope);
  assert.equal(snapshot.positions[0].stopRiskUsd, 18.5);
  assert.equal(snapshot.positions[0].stopRiskStatus, "VERIFIED");
  assert.equal(snapshot.positions[0].entryPrice, 2650);
  assert.equal(snapshot.positions[0].stopLoss, 2640);
});

test("unverified bot stop risk is preserved as unavailable for strategy fail-closed handling", async () => {
  const botPosition = {
    ticket: 12347, source: "BOT", valuationStatus: "VERIFIED",
    unrealizedProfitUsd: 0, accountRef: "acct-7", accountMode: "DEMO",
    symbol: "XAUUSD", direction: "BUY", volume: 0.02,
    entryPrice: 2650, stopLoss: 0, takeProfit: 2670,
    stopRiskAccountCurrency: null, stopRiskStatus: "UNAVAILABLE"
  };
  const snapshot = await makeAdapter({ ...portfolio, positions: [botPosition] }).loadSnapshot(scope);
  assert.equal(snapshot.positions[0].stopRiskUsd, null);
  assert.equal(snapshot.positions[0].stopRiskStatus, "UNAVAILABLE");
});

test("website MT5 bridge adapter invokes the same DEMO market-risk evaluator with exact candidate and quote", async () => {
  let received = null;
  const adapter = makeAdapter(portfolio, () => {}, {
    marketGateEvaluator: async input => {
      received = input;
      return {
        accountRef: input.accountRef,
        accountMode: "DEMO",
        instrument: input.instrument,
        decision: "BLOCK",
        allowEntries: false,
        executionAuthorized: false
      };
    }
  });
  const candidate = {
    direction: "BUY",
    confidence: 88,
    signalAsOf: new Date(999_000).toISOString(),
    riskReward: 2
  };
  const tick = { bid: 1.1000, ask: 1.1001, quoteAsOf: new Date(999_500).toISOString() };
  const result = await adapter.loadMarketRiskGate(scope, "EURUSD.a", {
    tick, analysis: candidate, now: 1_000_000
  });
  assert.equal(result.decision, "BLOCK");
  assert.equal(received.accountRef, "acct-7");
  assert.equal(received.accountMode, "DEMO");
  assert.equal(received.instrument, "EURUSD.a");
  assert.equal(received.direction, "BUY");
  assert.equal(received.confidence, 88);
  assert.equal(received.riskReward, 2);
  assert.equal(received.bid, 1.1);
  assert.equal(received.ask, 1.1001);
  assert.equal(received.quoteAsOf, tick.quoteAsOf);
  assert.equal(received.now, 1_000_000);
});

test("website MT5 bridge adapter fails closed for REAL market-risk requests", async () => {
  const adapter = makeAdapter();
  const result = await adapter.loadMarketRiskGate({ ...scope, accountMode: "REAL" }, "EURUSD", {});
  assert.equal(result.decision, "BLOCK");
  assert.equal(result.allowEntries, false);
  assert.equal(result.executionAuthorized, false);
});
