import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import { readFile } from "node:fs/promises";
import { createMt5BridgeAdapter } from "../lib/mt5-bridge-adapter.js";

const token = "mt5-bridge-test-token-with-sufficient-length";
const accountRef = "mt5-demo-primary";
const login = "12345678";

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitForServer(baseUrl, child) {
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw new Error("MT5 bridge child exited before becoming ready: " + (child.bridgeStderr || "no stderr captured"));
    try {
      const response = await fetch(baseUrl + "/v1/health", {
        headers: { Authorization: "Bearer " + token }
      });
      if (response.status === 200) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("MT5 bridge did not become ready.");
}

test("MT5 telemetry bridge authenticates a DEMO terminal and serves fresh broker snapshots only", async t => {
  const port = await freePort();
  const baseUrl = "http://127.0.0.1:" + port;
  const child = spawn(process.execPath, ["services/mt5-bridge/server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      MT5_BRIDGE_API_TOKEN: token,
      MT5_EXPECTED_ACCOUNT_REF: accountRef,
      MT5_EXPECTED_LOGIN: login,
      MT5_EXPECTED_SERVER: "Broker-Demo",
      MT5_EXPECTED_COMPANY: "Exness Technologies Ltd",
      MT5_BOT_MAGIC_NUMBER: "62026001"
    },
    stdio: ["ignore", "ignore", "pipe"]
  });
  child.bridgeStderr = "";
  child.stderr.on("data", chunk => { child.bridgeStderr += chunk.toString(); });
  t.after(() => {
    if (child.exitCode === null) child.kill("SIGTERM");
  });
  await waitForServer(baseUrl, child);

  const auth = { Authorization: "Bearer " + token };
  const jsonHeaders = { ...auth, "Content-Type": "application/json" };

  const oversizedPayloadResponse = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST",
    headers: jsonHeaders,
    body: "{\"oversized\":\"" + "x".repeat(256 * 1024) + "\"}"
  });
  assert.equal(oversizedPayloadResponse.status, 413);
  assert.equal((await oversizedPayloadResponse.json()).error, "BODY_TOO_LARGE");

  const malformedEncodedPath = await fetch(
    baseUrl + "/v1/accounts/" + accountRef + "%ZZ/portfolio",
    { headers: auth }
  );
  assert.equal(malformedEncodedPath.status, 404);

  const unauthorized = await fetch(baseUrl + "/v1/health");
  assert.equal(unauthorized.status, 401);

  const wrongLogin = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST", headers: jsonHeaders,
    body: JSON.stringify({
      protocolVersion: 1, accountRef, accountMode: "DEMO", login: "87654321",
      broker: "MT5", server: "Broker-Demo", company: "Different Broker", terminalConnected: true, brokerConnected: true,
      timestamp: new Date().toISOString()
    })
  });
  assert.equal(wrongLogin.status, 403);

  const wrongServer = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST", headers: jsonHeaders,
    body: JSON.stringify({
      protocolVersion: 1, accountRef, accountMode: "DEMO", login,
      broker: "MT5", server: "Different-Broker-Server",
      terminalConnected: true, brokerConnected: true,
      timestamp: new Date().toISOString()
    })
  });
  assert.equal(wrongServer.status, 403);

  const wrongCompany = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST", headers: jsonHeaders,
    body: JSON.stringify({
      protocolVersion: 1, accountRef, accountMode: "DEMO", login,
      broker: "MT5", server: "Broker-Demo", company: "Different Broker",
      terminalConnected: true, brokerConnected: true,
      timestamp: new Date().toISOString()
    })
  });
  assert.equal(wrongCompany.status, 403);

  const heartbeat = {
    protocolVersion: 1, accountRef, accountMode: "DEMO", login,
    broker: "MT5", server: "Broker-Demo", company: "Exness Technologies Ltd", terminalConnected: true, brokerConnected: true,
    terminalTradeAllowed: true, mqlTradeAllowed: true,
    accountTradeAllowed: true, expertTradeAllowed: true,
    botEnabled: false,
    killSwitchActive: true, killSwitchSupported: true, eaExecutionMode: "TELEMETRY_ONLY",
    timestamp: new Date().toISOString()
  };
  const acceptedHeartbeat = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST", headers: jsonHeaders, body: JSON.stringify(heartbeat)
  });
  assert.equal(acceptedHeartbeat.status, 202);

  const outOfOrderHeartbeat = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST", headers: jsonHeaders,
    body: JSON.stringify({ ...heartbeat, timestamp: new Date(Date.parse(heartbeat.timestamp) - 1).toISOString() })
  });
  assert.equal(outOfOrderHeartbeat.status, 403);

  const now = Date.now();
  const wrongSnapshotServer = {
    protocolVersion: 1, accountRef, accountMode: "DEMO", login, server: "Different-Broker-Server",
    timestamp: new Date(now).toISOString(), accountCurrency: "USD",
    balance: 10000, equity: 10000, freeMargin: 10000, positions: [], symbols: []
  };
  const rejectedWrongServerSnapshot = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST", headers: jsonHeaders, body: JSON.stringify(wrongSnapshotServer)
  });
  assert.equal(rejectedWrongServerSnapshot.status, 403);

  const wrongSnapshotLogin = {
    protocolVersion: 1, accountRef, accountMode: "DEMO", login: "87654321", server: "Broker-Demo",
    timestamp: new Date(now).toISOString(), accountCurrency: "USD",
    balance: 10000, equity: 10000, freeMargin: 10000, positions: [], symbols: []
  };
  const rejectedWrongLoginSnapshot = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST", headers: jsonHeaders, body: JSON.stringify(wrongSnapshotLogin)
  });
  assert.equal(rejectedWrongLoginSnapshot.status, 403);

  const m1End = Math.floor(now / 60000) * 60 - 60;
  const m5End = Math.floor(now / 300000) * 300 - 300;
  const makeCandles = (end, interval, count) => Array.from({ length: count }, (_, i) => {
    const price = 2300 + i * 0.01;
    return { epoch: end - (count - 1 - i) * interval,
      open: price, high: price + 0.05, low: price - 0.05, close: price + 0.02 };
  });
  const snapshot = {
    protocolVersion: 1, accountRef, accountMode: "DEMO", login, server: "Broker-Demo",
    timestamp: new Date(now).toISOString(),
    accountCurrency: "USD",
    balance: 10000, equity: 10020, margin: 10,
    freeMargin: 10010, marginLevel: 100200, leverage: 500,
    positions: [{
      ticket: "9001", symbol: "XAUUSD.a", direction: "BUY",
      volume: 0.02, entryPrice: 2350, stopLoss: 2348,
      takeProfit: 2355, profitAccountCurrency: 4.5,
      profitCurrency: "USD", magic: 62026001
    }],
    pendingOrders: [],
    symbols: [{
      symbol: "XAUUSD.a", digits: 2, point: 0.01,
      tradeTickSize: 0.01, tradeTickValue: 2,
    tradeTickValueLoss: 1, contractSize: 100,
      volumeMin: 0.01, volumeMax: 50, volumeStep: 0.01,
      stopsLevelPoints: 20, freezeLevelPoints: 10, tradeMode: 4,
      currencyBase: "XAU", currencyProfit: "USD", currencyMargin: "USD",
      bid: 2350, ask: 2350.2, quoteTimeMsc: now, tradeAllowed: true,
      m1Candles: makeCandles(m1End, 60, 180),
      m5Candles: makeCandles(m5End, 300, 120),
      m15Candles: makeCandles(Math.floor(now / 900000) * 900 - 900, 900, 60),
      h1Candles: makeCandles(Math.floor(now / 3600000) * 3600 - 3600, 3600, 40),
      h4Candles: makeCandles(Math.floor(now / 14400000) * 14400 - 14400, 14400, 30)
    }]
  };
  const missingPendingInventory = { ...snapshot };
  delete missingPendingInventory.pendingOrders;
  const missingPendingResponse = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST", headers: jsonHeaders, body: JSON.stringify(missingPendingInventory)
  });
  assert.equal(missingPendingResponse.status, 403);

  const malformedCandles = {
    ...snapshot,
    symbols: snapshot.symbols.map(symbol => ({
      ...symbol,
      m1Candles: symbol.m1Candles.map((candle, index) =>
        index === 25 ? { ...candle, epoch: candle.epoch + 60 } : candle)
    }))
  };
  const rejectedMalformedCandles = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST", headers: jsonHeaders, body: JSON.stringify(malformedCandles)
  });
  assert.equal(rejectedMalformedCandles.status, 400);

  const acceptedSnapshot = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST", headers: jsonHeaders, body: JSON.stringify(snapshot)
  });
  assert.equal(acceptedSnapshot.status, 202);

  const marketResponse = await fetch(baseUrl + "/v1/accounts/" + accountRef + "/symbols/XAUUSD.a/market", {
    headers: auth
  });
  assert.equal(marketResponse.status, 200);
  const marketData = await marketResponse.json();
  assert.equal(marketData.source, "MT5");
  assert.equal(marketData.broker, "MT5");
  assert.equal(marketData.accountMode, "DEMO");
  assert.equal(marketData.accountRef, accountRef);
  assert.equal(marketData.login, login);
  assert.equal(marketData.server, "Broker-Demo");
  assert.equal(marketData.instrument, "XAUUSD.a");
  assert.equal(marketData.m1Candles.length, 180);
  assert.equal(marketData.m5Candles.length, 120);
  assert.equal(marketData.m15Candles.length, 60);
  assert.equal(marketData.h1Candles.length, 40);
  assert.equal(marketData.h4Candles.length, 30);
  assert.ok(Date.parse(marketData.receivedAt) > 0);

  const outOfOrderSnapshot = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST", headers: jsonHeaders,
    body: JSON.stringify({ ...snapshot, timestamp: new Date(now - 1).toISOString() })
  });
  assert.equal(outOfOrderSnapshot.status, 403);

  const duplicateTimestamp = new Date().toISOString();
  const refreshedHeartbeat = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST", headers: jsonHeaders,
    body: JSON.stringify({ ...heartbeat, timestamp: duplicateTimestamp })
  });
  assert.equal(refreshedHeartbeat.status, 202);

  const duplicateSymbolSnapshot = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST", headers: jsonHeaders,
    body: JSON.stringify({
      ...snapshot,
      timestamp: duplicateTimestamp,
      symbols: [...snapshot.symbols, snapshot.symbols[0]]
    })
  });
  assert.equal(duplicateSymbolSnapshot.status, 403);

  const health = await fetch(baseUrl + "/v1/health", { headers: auth }).then(r => r.json());
  assert.equal(health.mode, "DEMO_TELEMETRY_ONLY");
  assert.equal(health.orderSubmissionEnabled, false);
  assert.equal(health.connected, true);
  assert.equal(health.terminalConnected, true);
  assert.equal(health.brokerConnected, true);
  assert.equal(health.marketDataFresh, true);

  const portfolioResponse = await fetch(
    baseUrl + "/v1/accounts/" + accountRef + "/portfolio", { headers: auth }
  );
  assert.equal(portfolioResponse.status, 200);
  const portfolio = await portfolioResponse.json();
  assert.equal(portfolio.accountMode, "DEMO");
  assert.equal(portfolio.positions[0].source, "BOT");
  assert.equal(portfolio.positions[0].valuationStatus, "VERIFIED");
  assert.equal(portfolio.emergency.killSwitchSupported, true);
  assert.equal(portfolio.emergency.killSwitchActive, true);
  assert.equal(portfolio.emergency.botEnabled, false);

  const adapter = createMt5BridgeAdapter({
    baseUrl: "https://mt5-bridge.example.test", apiToken: token, now: () => Date.now(),
    fetchImpl: (url, options) => fetch(url.replace("https://mt5-bridge.example.test", baseUrl), options)
  });
  const normalized = await adapter.loadSnapshot({
    userId: "integration-user", accountMode: "DEMO", broker: "MT5", accountRef
  });
  assert.equal(normalized.positions.length, 1);
  assert.equal(normalized.positions[0].broker, "MT5");
  assert.equal(normalized.positions[0].source, "BOT");
  assert.equal(normalized.positions[0].profitUsd, 4.5);
  assert.deepEqual(normalized.pendingOrders, []);
  assert.equal(normalized.emergency.killSwitchSupported, true);
  assert.equal(normalized.emergency.killSwitchActive, true);
  assert.equal(normalized.emergency.botEnabled, false);

  const disconnectedHeartbeat = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST", headers: jsonHeaders,
    body: JSON.stringify({
      ...heartbeat,
      terminalConnected: false,
      brokerConnected: false,
      timestamp: new Date().toISOString()
    })
  });
  assert.equal(disconnectedHeartbeat.status, 202);
  const disconnectedHealth = await fetch(baseUrl + "/v1/health", { headers: auth }).then(r => r.json());
  assert.equal(disconnectedHealth.connected, false);
  assert.equal(disconnectedHealth.terminalConnected, false);
  assert.equal(disconnectedHealth.brokerConnected, false);
  assert.equal(disconnectedHealth.marketDataFresh, true);

  const restoredHeartbeat = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST", headers: jsonHeaders,
    body: JSON.stringify({
      ...heartbeat,
      timestamp: new Date().toISOString()
    })
  });
  assert.equal(restoredHeartbeat.status, 202);
  const restoredSnapshot = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST", headers: jsonHeaders,
    body: JSON.stringify({
      ...snapshot,
      timestamp: new Date().toISOString(),
      symbols: snapshot.symbols.map(item => ({ ...item, quoteTimeMsc: Date.now() }))
    })
  });
  assert.equal(restoredSnapshot.status, 202);

  const spec = await fetch(
    baseUrl + "/v1/accounts/" + accountRef + "/symbols/XAUUSD.a/specification",
    { headers: auth }
  ).then(r => r.json());
  assert.equal(spec.symbol, "XAUUSD.a");
  assert.equal(spec.tradeMode, "FULL");
  const quote = await fetch(
    baseUrl + "/v1/accounts/" + accountRef + "/symbols/XAUUSD.a/quote",
    { headers: auth }
  ).then(r => r.json());
  assert.equal(quote.bid, 2350);
  assert.equal(quote.ask, 2350.2);
  assert.equal(quote.tradeAllowed, true);

  const tradingDisabledHeartbeat = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST", headers: jsonHeaders,
    body: JSON.stringify({
      ...heartbeat,
      mqlTradeAllowed: false,
      timestamp: new Date().toISOString()
    })
  });
  assert.equal(tradingDisabledHeartbeat.status, 202);
  const disabledQuote = await fetch(
    baseUrl + "/v1/accounts/" + accountRef + "/symbols/XAUUSD.a/quote",
    { headers: auth }
  ).then(r => r.json());
  assert.equal(disabledQuote.tradeAllowed, false);

  const staleSnapshot = {
    ...snapshot,
    timestamp: new Date().toISOString(),
    symbols: snapshot.symbols.map(item => ({ ...item, quoteTimeMsc: Date.now() - 5000 }))
  };
  const staleAccepted = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST", headers: jsonHeaders, body: JSON.stringify(staleSnapshot)
  });
  assert.equal(staleAccepted.status, 202);
  const staleHealth = await fetch(baseUrl + "/v1/health", { headers: auth }).then(r => r.json());
  assert.equal(staleHealth.connected, false);
  assert.equal(staleHealth.marketDataFresh, false);
  const stalePortfolio = await fetch(
    baseUrl + "/v1/accounts/" + accountRef + "/portfolio", { headers: auth }
  );
  assert.equal(stalePortfolio.status, 503);

  const realSnapshot = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST", headers: jsonHeaders,
    body: JSON.stringify({ ...snapshot, accountMode: "REAL" })
  });
  assert.equal(realSnapshot.status, 403);

  const otherAccount = await fetch(
    baseUrl + "/v1/accounts/someone-else/portfolio", { headers: auth }
  );
  assert.equal(otherAccount.status, 503);

  const zeroBalanceSnapshot = {
    ...snapshot,
    timestamp: new Date().toISOString(),
    balance: 0,
    equity: 0,
    freeMargin: 0,
    symbols: snapshot.symbols.map(item => ({ ...item, quoteTimeMsc: Date.now() }))
  };
  const zeroBalanceResponse = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST", headers: jsonHeaders, body: JSON.stringify(zeroBalanceSnapshot)
  });
  assert.equal(zeroBalanceResponse.status, 202,
    "a zero-balance DEMO snapshot must remain available to protection logic");
});

test("MT5 telemetry bridge never exposes an order-submission endpoint", async t => {
  const port = await freePort();
  const baseUrl = "http://127.0.0.1:" + port;
  const child = spawn(process.execPath, ["services/mt5-bridge/server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env, PORT: String(port),
      MT5_BRIDGE_API_TOKEN: token,
      MT5_EXPECTED_ACCOUNT_REF: accountRef,
      MT5_EXPECTED_LOGIN: login,
      MT5_EXPECTED_SERVER: "Broker-Demo"
    },
    stdio: "ignore"
  });
  t.after(() => {
    if (child.exitCode === null) child.kill("SIGTERM");
  });
  await waitForServer(baseUrl, child);
  const response = await fetch(baseUrl + "/v1/accounts/" + accountRef + "/orders", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ side: "BUY", volume: 0.01 })
  });
  assert.equal(response.status, 404);
});

test("MT5 terminal bridge keeps V2 broker execution opt-in and guarded", async () => {
  const source = await readFile("mt5/Experts/YoungTigerBridge.mq5", "utf8");
  assert.ok(source.includes("ACCOUNT_TRADE_MODE_DEMO"));
  assert.ok(source.includes('CurrentAccountMode() != "DEMO"'));
  assert.ok(source.includes("DEMO account required; REAL execution is locked"));
  assert.ok(source.includes("Original DEMO account binding changed; telemetry and management halted"));
  assert.ok(source.includes("g_bound_login=(long)AccountInfoInteger(ACCOUNT_LOGIN)"));
  assert.ok(source.includes("g_bound_server=AccountInfoString(ACCOUNT_SERVER)"));
  assert.ok(source.includes("InpEnableDemoExecutionProtocolV2 = false"));
  assert.ok(source.includes("InpEmergencyStopActive = true"));
  assert.ok(source.includes("PollDemoExecutionCommandsV2()"));
  assert.ok(source.includes("request.action=TRADE_ACTION_DEAL"));
  assert.ok(source.includes("request.action=TRADE_ACTION_SLTP"));
  assert.ok(source.includes("request.action=TRADE_ACTION_REMOVE"));
  assert.ok(source.includes("V2RecoverPending"));
  assert.ok(source.includes("g_v2_ledger_file"));
  assert.ok(source.includes("TELEMETRY_ONLY"));
  assert.ok(source.includes("BuildPendingOrderSnapshots()"));
  assert.ok(source.includes("BuildRecentDealSnapshots()"));
  assert.ok(source.includes("AccountInfoString(ACCOUNT_COMPANY)"));
  const v1Start = source.indexOf("bool ProcessCommandLine(");
  const v1End = source.indexOf("void PollDemoCommands()", v1Start);
  assert.ok(v1Start >= 0 && v1End > v1Start);
  assert.doesNotMatch(source.slice(v1Start, v1End), /TRADE_ACTION_DEAL|TRADE_ACTION_PENDING/);
  assert.ok(!source.includes("CTrade"));
  assert.ok(!source.includes("PositionClose("));
  assert.ok(!source.includes("OrderModify("));
});
test("both MT5 bridge server modes expose the same DEMO-only candle market contract", async () => {
  const [single, multi] = await Promise.all([
    readFile(new URL("../services/mt5-bridge/server.js", import.meta.url), "utf8"),
    readFile(new URL("../services/mt5-bridge/multi-tenant-server.js", import.meta.url), "utf8")
  ]);
  for (const source of [single, multi]) {
    assert.match(source, /\(specification\|quote\|market\)/);
    assert.match(source, /parsed\.resource === "market"/);
    assert.match(source, /MT5_DEMO_CANDLE_DATA_UNAVAILABLE/);
    assert.match(source, /m1Candles: item\.m1Candles/);
    assert.match(source, /m5Candles: item\.m5Candles/);
  }
});

test("MT5 bridge snapshot carries broker-verified stop risk for bot positions and pending orders", async () => {
  const source = await readFile("mt5/Experts/YoungTigerBridge.mq5", "utf8");
  assert.match(source, /stopRiskAccountCurrency/);
  assert.match(source, /stopRiskStatus/);
  assert.match(source, /OrderCalcProfit\(riskOrderType,symbol,currentVolume,riskEntryPrice,stopLoss,pnlAtStop\)/);
  assert.match(source, /ORDER_PRICE_STOPLIMIT/);
  assert.match(source, /bot pending-order stop risk cannot be verified/);
  assert.match(source, /bot position stop risk cannot be verified/);
});
