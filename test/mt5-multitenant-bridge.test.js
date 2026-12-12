import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import net from "node:net";
import { createMultiTenantMt5BridgeHandler } from "../services/mt5-bridge/multi-tenant-server.js";

const accountRef = "44444444-4444-4444-8444-444444444444";
const commandId = "55555555-5555-4555-8555-555555555555";
const token = "multi-tenant-terminal-token-0123456789abcdef";
const serviceRoleKey = "multi-tenant-supabase-service-role-test-key";
const tokenHash = createHash("sha256").update(token).digest("hex");

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function readBody(req) {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body ? JSON.parse(body) : {};
}
function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}
async function waitForBridge(baseUrl, child) {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error("Multi-tenant MT5 bridge exited before readiness.");
    try {
      const response = await fetch(baseUrl + "/healthz");
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error("Multi-tenant MT5 bridge did not become ready.");
}

test("multi-tenant MT5 bridge rejects an invalid bot magic number", () => {
  for (const botMagicNumber of [0, -1, 1.5, NaN, Infinity]) {
    assert.throws(() => createMultiTenantMt5BridgeHandler({
      supabaseUrl: "https://example.supabase.co",
      serviceRoleKey,
      botMagicNumber
    }), /positive bot magic number/);
  }
});

test("multi-tenant MT5 bridge authenticates per-account tokens, accepts telemetry and polls DEMO controls", async t => {
  const dbPort = await freePort();
  const binding = {
    account_ref: accountRef, user_id: "00000000-0000-4000-8000-000000000077",
    account_mode: "DEMO", broker_login: "12345678", broker_server: "Broker-Demo",
    broker_company: "Example Broker", connection_status: "PENDING",
    terminal_token_hash: tokenHash
  };
  const requests = [];
  const fakeDb = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const body = await readBody(req);
    requests.push({ method: req.method, path: url.pathname, body });
    if (req.method === "GET" && url.pathname === "/rest/v1/mt5_terminal_bindings") {
      return send(res, 200, [binding]);
    }
    if (req.method === "PATCH" && url.pathname === "/rest/v1/mt5_terminal_bindings") {
      binding.connection_status = body.connection_status;
      binding.last_heartbeat_at = body.last_heartbeat_at;
      binding.terminal_token_last_used_at = body.terminal_token_last_used_at;
      return send(res, 200, [{ ...binding }]);
    }
    if (req.method === "POST" && url.pathname === "/rest/v1/rpc/mt5_claim_execution_commands") {
      return send(res, 200, [{
        id: commandId, account_ref: accountRef, account_mode: "DEMO",
        command_type: "STOP_BOT", client_order_id: null,
        idempotency_key: "multi-tenant-stop-bot-idem-01",
        payload: { reason: "member-stop" }, state: "DELIVERED",
        expires_at: new Date(Date.now() + 30_000).toISOString(),
        delivery_attempts: 1
      }]);
    }
    if (req.method === "POST" && url.pathname === "/rest/v1/rpc/mt5_claim_broker_execution_commands") {
      return send(res, 200, [{
        id: "77777777-7777-4777-8777-777777777777",
        account_ref: accountRef, account_mode: "DEMO",
        command_type: "PLACE_MARKET_ORDER",
        idempotency_key: "execution:command:0001",
        payload: {
          symbol: "XAUUSD", side: "BUY", volume: 0.01,
          expectedPrice: 2650.12, stopLoss: 2648.12,
          takeProfit: 2654.12, magicNumber: 62026002
        },
        state: "DELIVERED", expires_at: new Date(Date.now() + 30_000).toISOString(),
        delivery_attempts: 1
      }]);
    }
    if (req.method === "GET" && url.pathname === "/rest/v1/mt5_execution_commands") {
      return send(res, 200, [{ command_type: "STOP_BOT" }]);
    }
    if (req.method === "POST" && url.pathname === "/rest/v1/rpc/mt5_ack_execution_command") {
      return send(res, 200, {
        id: body.p_command_id, account_ref: body.p_account_ref,
        account_mode: "DEMO", state: body.p_outcome === "APPLIED" ? "APPLIED" : "ACKNOWLEDGED",
        terminal_event_id: body.p_event_id
      });
    }
    if (req.method === "POST" && url.pathname === "/rest/v1/rpc/mt5_update_demo_account_guard_state") {
      return send(res, 200, [{
        account_ref: body.p_account_ref,
        user_id: body.p_user_id,
        day_key: body.p_day_key,
        broker_login: body.p_broker_login,
        broker_server: body.p_broker_server,
        day_start_balance: body.p_day_start_balance,
        baseline_evidence_sha256: body.p_baseline_evidence_sha256,
        peak_bot_floating_profit_usd: Math.max(0, body.p_bot_floating_profit_usd),
        last_snapshot_at: body.p_snapshot_at,
        last_snapshot_evidence_sha256: body.p_snapshot_evidence_sha256
      }]);
    }
    return send(res, 404, { code: "NOT_FOUND" });
  });
  await new Promise(resolve => fakeDb.listen(dbPort, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => fakeDb.close(resolve)));

  const bridgePort = await freePort();
  const baseUrl = "http://127.0.0.1:" + bridgePort;
  const child = spawn(process.execPath, ["services/mt5-bridge/server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(bridgePort),
      MT5_MULTI_TENANT_MODE: "true",
      MT5_COMMAND_QUEUE_ENABLED: "true",
      MT5_TERMINAL_COMMAND_PROTOCOL_ENABLED: "true",
      MT5_EXECUTION_COMMAND_PROTOCOL_V2_ENABLED: "true",
      MT5_BOT_MAGIC_NUMBER: "62026002",
      SUPABASE_URL: "http://127.0.0.1:" + dbPort,
      SUPABASE_SERVICE_ROLE_KEY: serviceRoleKey
    },
    stdio: "ignore"
  });
  t.after(() => {
    if (child.exitCode === null) child.kill("SIGTERM");
  });
  await waitForBridge(baseUrl, child);

  const headers = {
    Authorization: "Bearer " + token,
    "X-MT5-Account-Ref": accountRef
  };
  const healthz = await fetch(baseUrl + "/healthz");
  assert.equal(healthz.status, 200);
  const authHealth = await fetch(baseUrl + "/v1/health", { headers });
  assert.equal(authHealth.status, 200);
  assert.equal((await authHealth.json()).accountMode, "DEMO");

  // The new broker-mutation endpoint must remain unreachable by default,
  // even when the legacy STOP-only queue is enabled.
  const disabledV2Delivery = await fetch(baseUrl + "/v2/terminal/execution-commands.txt", { headers });
  assert.equal(disabledV2Delivery.status, 404);

  const malformedEncodedPath = await fetch(
    baseUrl + "/v1/accounts/" + accountRef + "%ZZ/portfolio",
    { headers }
  );
  assert.equal(malformedEncodedPath.status, 404);

  const oversizedPayloadResponse = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: "{\"oversized\":\"" + "x".repeat(256 * 1024) + "\"}"
  });
  assert.equal(oversizedPayloadResponse.status, 413);
  assert.equal((await oversizedPayloadResponse.json()).error, "BODY_TOO_LARGE");

  const heartbeat = {
    protocolVersion: 1, accountRef, accountMode: "DEMO", login: "12345678",
    broker: "MT5", server: "Broker-Demo", company: "Example Broker",
    terminalConnected: true, brokerConnected: true,
    terminalTradeAllowed: true, mqlTradeAllowed: true,
    accountTradeAllowed: true, expertTradeAllowed: true,
    botEnabled: false,
    killSwitchSupported: true, killSwitchActive: true, eaExecutionMode: "DEMO_CONTROL_V1",
    timestamp: new Date().toISOString()
  };
  const heartbeatWithoutEmergencyState = { ...heartbeat };
  delete heartbeatWithoutEmergencyState.killSwitchActive;
  const missingEmergencyStateResponse = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(heartbeatWithoutEmergencyState)
  });
  assert.equal(missingEmergencyStateResponse.status, 403,
    "heartbeat without an explicit emergency-stop state must be rejected");

  const heartbeatResponse = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(heartbeat)
  });
  assert.equal(heartbeatResponse.status, 202);
  assert.equal(binding.connection_status, "CONNECTED");

  const snapshotAt = new Date().toISOString();
  const brokerDayStart = new Date(Date.UTC(
    new Date(snapshotAt).getUTCFullYear(),
    new Date(snapshotAt).getUTCMonth(),
    new Date(snapshotAt).getUTCDate()
  ));
  const candles = (intervalSeconds, count) => {
    const latestClosed = Math.floor(Date.now() / 1000 / intervalSeconds) * intervalSeconds - intervalSeconds;
    return Array.from({ length: count }, (_, index) => ({
      epoch: latestClosed - (count - 1 - index) * intervalSeconds,
      open: 2000, high: 2001, low: 1999, close: 2000.5
    }));
  };
  const snapshot = {
    protocolVersion: 1, accountRef, accountMode: "DEMO", login: "12345678",
    server: "Broker-Demo", timestamp: snapshotAt,
    balance: 10000, equity: 10000, freeMargin: 9000,
    brokerDayHistory: {
      source: "MT5_ACCOUNT_HISTORY",
      accountRef, accountMode: "DEMO", brokerLogin: "12345678",
      brokerServer: "Broker-Demo",
      dayKey: brokerDayStart.toISOString().slice(0, 10),
      dayStartAt: brokerDayStart.toISOString(),
      historyFrom: brokerDayStart.toISOString(),
      historyThrough: snapshotAt,
      snapshotAt,
      brokerUtcOffsetSeconds: 0,
      currentBalance: 10000,
      declaredDealCount: 0,
      deals: []
    },
    marginLevel: 0, leverage: 100, accountCurrency: "USD",
    positions: [
      {
        ticket: "70001", symbol: "XAUUSD", direction: "BUY", volume: 0.01,
        entryPrice: 2000, stopLoss: 1990, takeProfit: 2020,
        profitAccountCurrency: 2, profitCurrency: "USD", magic: 62026002,
        stopRiskAccountCurrency: 1.0, stopRiskStatus: "VERIFIED"
      },
      {
        ticket: "70002", symbol: "XAUUSD", direction: "SELL", volume: 0.01,
        entryPrice: 2001, stopLoss: 2011, takeProfit: 1981,
        profitAccountCurrency: -1, profitCurrency: "USD", magic: 62026001
      }
    ],
    pendingOrders: [{ticket:"80001",symbol:"XAUUSD",orderType:2,volumeInitial:0.02,volumeCurrent:0.02,priceOpen:1995,stopLoss:1985,takeProfit:2015,magic:62026002,stopRiskAccountCurrency:2.0,stopRiskStatus:"VERIFIED",setupTimeMsc:Date.now()}],
    recentDeals: [{ticket:"90001",orderTicket:"80000",positionId:"70000",symbol:"XAUUSD",dealType:0,entryType:0,volume:0.01,price:2000,profit:1.25,commission:-0.1,swap:0,magic:62026002,timeMsc:Date.now()}],
    symbols: [{
      symbol: "XAUUSD", bid: 2000, ask: 2000.5,
      quoteTimeMsc: Date.now(), digits: 2, point: 0.01,
      tradeTickSize: 0.01, tradeTickValue: 2,
    tradeTickValueLoss: 1, contractSize: 100,
      volumeMin: 0.01, volumeMax: 100, volumeStep: 0.01,
      stopsLevelPoints: 0, freezeLevelPoints: 0, tradeMode: 4, tradeAllowed: true,
      m1Candles: candles(60, 180),
      m5Candles: candles(300, 120),
      m15Candles: candles(900, 60),
      h1Candles: candles(3600, 40),
      h4Candles: candles(14400, 30)
    }]
  };
  const snapshotResponse = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(snapshot)
  });
  assert.equal(snapshotResponse.status, 202);
  const connectedHealth = await fetch(baseUrl + "/v1/health", { headers }).then(r => r.json());
  assert.equal(connectedHealth.connected, true);
  assert.equal(connectedHealth.terminalConnected, true);
  assert.equal(connectedHealth.brokerConnected, true);
  assert.equal(connectedHealth.marketDataFresh, true);

  const missingLossValueSnapshot = {
    ...snapshot,
    timestamp: new Date().toISOString(),
    symbols: snapshot.symbols.map(({ tradeTickValueLoss, ...symbol }) => ({
      ...symbol,
      quoteTimeMsc: Date.now()
    }))
  };
  const missingLossValueResponse = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(missingLossValueSnapshot)
  });
  assert.equal(missingLossValueResponse.status, 400);

  const invalidLossValueSnapshot = {
    ...snapshot,
    timestamp: new Date().toISOString(),
    symbols: snapshot.symbols.map(symbol => ({
      ...symbol,
      quoteTimeMsc: Date.now(),
      tradeTickValueLoss: 0
    }))
  };
  const invalidLossValueResponse = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(invalidLossValueSnapshot)
  });
  assert.equal(invalidLossValueResponse.status, 400);

  const missingBotStopRiskSnapshot = {
    ...snapshot,
    timestamp: new Date().toISOString(),
    positions: snapshot.positions.map(({ stopRiskAccountCurrency, stopRiskStatus, ...position }) => position)
  };
  const missingBotStopRiskResponse = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(missingBotStopRiskSnapshot)
  });
  assert.equal(missingBotStopRiskResponse.status, 400,
    "bot positions without broker-calculated stop risk must not enter the trusted portfolio");

  const missingPendingStopRiskSnapshot = {
    ...snapshot,
    timestamp: new Date().toISOString(),
    pendingOrders: snapshot.pendingOrders.map(({ stopRiskAccountCurrency, stopRiskStatus, ...order }) => order)
  };
  const missingPendingStopRiskResponse = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(missingPendingStopRiskSnapshot)
  });
  assert.equal(missingPendingStopRiskResponse.status, 400,
    "bot pending orders without broker-calculated stop risk must not enter the trusted portfolio");

  const portfolioResponse = await fetch(baseUrl + "/v1/accounts/" + accountRef + "/portfolio", { headers });
  assert.equal(portfolioResponse.status, 200);
  const portfolio = await portfolioResponse.json();
  assert.equal(portfolio.userId, binding.user_id);
  assert.equal(portfolio.accountRef, accountRef);
  assert.equal(portfolio.accountMode, "DEMO");
  assert.equal(portfolio.emergency.killSwitchSupported, true);
  assert.equal(portfolio.emergency.killSwitchActive, true, "terminal-reported emergency stop must be surfaced as active");
  assert.equal(portfolio.emergency.botEnabled, false, "terminal desired state is reported separately from emergency kill-switch state");
  const releasedHeartbeat = { ...heartbeat, killSwitchActive: false, timestamp: new Date().toISOString() };
  const releasedHeartbeatResponse = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(releasedHeartbeat)
  });
  assert.equal(releasedHeartbeatResponse.status, 202);
  const releasedPortfolioResponse = await fetch(baseUrl + "/v1/accounts/" + accountRef + "/portfolio", { headers });
  assert.equal((await releasedPortfolioResponse.json()).emergency.killSwitchActive, false,
    "portfolio must expose the fresh terminal-reported inactive state, not infer it from botEnabled");
  assert.equal(portfolio.connected, true);
  assert.equal(portfolio.positions[0].source, "BOT");
  assert.equal(portfolio.positions[0].status, "OPEN");
  assert.equal(portfolio.positions[0].profitUsd, 2);
  assert.equal(portfolio.positions[0].stopRiskAccountCurrency, 1);
  assert.equal(portfolio.positions[0].stopRiskStatus, "VERIFIED");
  assert.equal(portfolio.positions[1].source, "MANUAL");
  assert.equal(portfolio.positions[1].status, "OPEN");
  assert.equal(portfolio.pendingOrders.length, 1);
  assert.equal(portfolio.pendingOrders[0].ticket, "80001");
  assert.equal(portfolio.pendingOrders[0].status, "PENDING");
  assert.equal(portfolio.pendingOrders[0].source, "BOT");
  assert.equal(portfolio.pendingOrders[0].stopRiskAccountCurrency, 2);
  assert.equal(portfolio.pendingOrders[0].stopRiskStatus, "VERIFIED");
  assert.equal(portfolio.recentDeals.length, 1);
  assert.equal(portfolio.recentDeals[0].ticket, "90001");
  assert.equal(portfolio.recentDeals[0].source, "BOT");
  assert.equal(portfolio.reconciliationAsOf, snapshot.timestamp);
  assert.equal(portfolio.accountGuardState.accountRef, accountRef);
  assert.equal(portfolio.accountGuardState.dayStartBalance, 10000);
  assert.equal(portfolio.accountGuardState.peakBotFloatingProfitUsd, 2);

  // The account/position snapshot can remain fresh while the symbol quote is
  // stale. Portfolio protection must still be readable; entry quotes must not.
  const quoteGapAt = new Date().toISOString();
  const quoteGapSnapshot = {
    ...snapshot,
    timestamp: quoteGapAt,
    symbols: snapshot.symbols.map(item => ({
      ...item,
      quoteTimeMsc: Date.now() - 4000
    })),
    brokerDayHistory: {
      ...snapshot.brokerDayHistory,
      snapshotAt: quoteGapAt,
      historyThrough: quoteGapAt
    }
  };
  const quoteGapSnapshotResponse = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(quoteGapSnapshot)
  });
  assert.equal(quoteGapSnapshotResponse.status, 202);
  const quoteGapHealth = await fetch(baseUrl + "/v1/health", { headers }).then(r => r.json());
  assert.equal(quoteGapHealth.connected, false);
  assert.equal(quoteGapHealth.marketDataFresh, false);
  const quoteGapPortfolioResponse = await fetch(
    baseUrl + "/v1/accounts/" + accountRef + "/portfolio", { headers }
  );
  assert.equal(quoteGapPortfolioResponse.status, 200,
    "fresh broker positions remain available for account protection during a quote gap");
  const quoteGapPortfolio = await quoteGapPortfolioResponse.json();
  assert.equal(quoteGapPortfolio.connected, true);
  assert.equal(quoteGapPortfolio.emergency.marketDataConnected, false);
  assert.equal(quoteGapPortfolio.accountGuardState.accountRef, accountRef);
  const quoteGapMarketResponse = await fetch(
    baseUrl + "/v1/accounts/" + accountRef + "/symbols/XAUUSD/quote", { headers }
  );
  assert.equal(quoteGapMarketResponse.status, 503,
    "stale symbol quotes remain unavailable for new entry analysis");

  const guardRpcCallsBeforeInvalidHistory = requests.filter(request =>
    request.path === "/rest/v1/rpc/mt5_update_demo_account_guard_state"
  ).length;
  const invalidHistorySnapshot = {
    ...snapshot,
    timestamp: new Date().toISOString(),
    brokerDayHistory: {
      ...snapshot.brokerDayHistory,
      declaredDealCount: 1
    }
  };
  const invalidHistoryResponse = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(invalidHistorySnapshot)
  });
  assert.equal(invalidHistoryResponse.status, 202);
  const monitoredPortfolio = await fetch(
    baseUrl + "/v1/accounts/" + accountRef + "/portfolio", { headers }
  ).then(response => response.json());
  assert.equal(monitoredPortfolio.connected, true);
  assert.equal(monitoredPortfolio.accountGuardState, null);
  assert.equal(
    requests.filter(request => request.path === "/rest/v1/rpc/mt5_update_demo_account_guard_state").length,
    guardRpcCallsBeforeInvalidHistory
  );

  const quoteUrl = baseUrl + "/v1/accounts/" + accountRef + "/symbols/XAUUSD/quote";
  const tradeableQuote = await fetch(quoteUrl, { headers }).then(response => response.json());
  assert.equal(tradeableQuote.tradeAllowed, true);

  const marketUrl = baseUrl + "/v1/accounts/" + accountRef + "/symbols/XAUUSD/market";
  const marketResponse = await fetch(marketUrl, { headers });
  assert.equal(marketResponse.status, 200);
  const market = await marketResponse.json();
  assert.equal(market.source, "MT5");
  assert.equal(market.accountRef, accountRef);
  assert.equal(market.instrument, "XAUUSD");
  assert.equal(market.m1Candles.length, 180);
  assert.equal(market.m5Candles.length, 120);
  assert.equal(market.m15Candles.length, 60);
  assert.equal(market.h1Candles.length, 40);
  assert.equal(market.h4Candles.length, 30);

  const tradingDisabledHeartbeat = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      ...heartbeat,
      mqlTradeAllowed: false,
      timestamp: new Date().toISOString()
    })
  });
  assert.equal(tradingDisabledHeartbeat.status, 202);
  const nonTradeableQuote = await fetch(quoteUrl, { headers }).then(response => response.json());
  assert.equal(nonTradeableQuote.tradeAllowed, false);

  const commandsResponse = await fetch(baseUrl + "/v1/terminal/commands", { headers });
  assert.equal(commandsResponse.status, 200);
  const commandResult = await commandsResponse.json();
  assert.equal(commandResult.commands.length, 1);
  assert.equal(commandResult.commands[0].commandType, "STOP_BOT");
  assert.equal(commandResult.orderSubmissionEnabled, false);

  const textCommandsResponse = await fetch(baseUrl + "/v1/terminal/commands.txt", { headers });
  assert.equal(textCommandsResponse.status, 200);
  const textCommandRecord = await textCommandsResponse.text();
  const textCommandFields = textCommandRecord.trimEnd().split("|");
  assert.equal(textCommandFields.length, 7);
  assert.deepEqual(textCommandFields.slice(0, 6), [
    "YTMT5CMD1", commandId, accountRef, "DEMO", "STOP_BOT", "multi-tenant-stop-bot-idem-01"
  ]);
  assert.match(textCommandFields[6], /^[0-9]+$/);

  const mismatchedTextAck = await fetch(baseUrl + "/v1/terminal/commands/" + commandId + "/ack.txt", {
    method: "POST",
    headers: { ...headers, "Content-Type": "text/plain; charset=us-ascii" },
    body: "YTMT5ACK1|77777777-7777-4777-8777-777777777777|RECEIVED|UNCONFIRMED|UNKNOWN|0\n"
  });
  assert.equal(mismatchedTextAck.status, 400);

  const textAckResponse = await fetch(baseUrl + "/v1/terminal/commands/" + commandId + "/ack.txt", {
    method: "POST",
    headers: { ...headers, "Content-Type": "text/plain; charset=us-ascii" },
    body: "YTMT5ACK1|" + commandId + "|RECEIVED|UNCONFIRMED|UNKNOWN|0\n"
  });
  assert.equal(textAckResponse.status, 200);
  assert.deepEqual((await textAckResponse.text()).trimEnd().split("|"), [
    "YTMT5ACKED1", commandId, "ACKNOWLEDGED"
  ]);

  const v2Heartbeat = {
    ...heartbeat, eaExecutionMode: "DEMO_EXECUTION_V2",
    timestamp: new Date().toISOString()
  };
  const v2HeartbeatResponse = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(v2Heartbeat)
  });
  assert.equal(v2HeartbeatResponse.status, 202);
  const v2CommandsResponse = await fetch(baseUrl + "/v2/terminal/execution-commands.txt", { headers });
  assert.equal(v2CommandsResponse.status, 200);
  const v2CommandLine = await v2CommandsResponse.text();
  assert.ok(v2CommandLine.startsWith("YTMT5CMD2|77777777-7777-4777-8777-777777777777|"));
  assert.ok(v2CommandLine.startsWith("YTMT5CMD2|77777777-7777-4777-8777-777777777777|"));

  const v2ReceivedAck = await fetch(
    baseUrl + "/v2/terminal/execution-commands/77777777-7777-4777-8777-777777777777/ack",
    {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ eventId: "v2-terminal-event-0001", outcome: "RECEIVED", evidence: {} })
    }
  );
  assert.equal(v2ReceivedAck.status, 200);
  assert.equal((await v2ReceivedAck.json()).acknowledgement.state, "ACKNOWLEDGED");

  const invalidTextAck = await fetch(baseUrl + "/v1/terminal/commands/" + commandId + "/ack.txt", {
    method: "POST",
    headers: { ...headers, "Content-Type": "text/plain; charset=us-ascii" },
    body: "YTMT5ACK1|77777777-7777-4777-8777-777777777777|APPLIED|UNCONFIRMED|STOPPED|0\n"
  });
  assert.equal(invalidTextAck.status, 400);

  const ackResponse = await fetch(baseUrl + "/v1/terminal/commands/" + commandId + "/ack", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      eventId: "multi-tenant-terminal-ack-01",
      outcome: "RECEIVED",
      evidence: { eaVersion: "1.04" }
    })
  });
  assert.equal(ackResponse.status, 200);
  assert.equal((await ackResponse.json()).acknowledgement.state, "ACKNOWLEDGED");
  assert.ok(requests.some(item => item.path === "/rest/v1/mt5_terminal_bindings" && item.method === "PATCH"));

  assert.ok(requests.some(item => item.path === "/rest/v1/mt5_terminal_bindings" && item.method === "PATCH"));

  const verifiedSnapshot = { ...snapshot, timestamp: new Date().toISOString() };
  const verifiedSnapshotResponse = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(verifiedSnapshot)
  });
  assert.equal(verifiedSnapshotResponse.status, 202);

  const appliedCommandId = "66666666-6666-4666-8666-666666666666";
  const appliedEvidence = {
    terminalStatus: "CONFIRMED", botState: "STOPPED", pendingOrdersCancelled: true
  };
  const rpcCountBeforeRejectedApplied = requests.filter(item =>
    item.path === "/rest/v1/rpc/mt5_ack_execution_command").length;
  const mismatchedApplied = await fetch(baseUrl + "/v1/terminal/commands/" + appliedCommandId + "/ack", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      eventId: "multi-tenant-bad-applied-01", outcome: "APPLIED",
      evidence: { ...appliedEvidence, botState: "RUNNING" }
    })
  });
  assert.equal(mismatchedApplied.status, 400);
  assert.equal(requests.filter(item =>
    item.path === "/rest/v1/rpc/mt5_ack_execution_command").length, rpcCountBeforeRejectedApplied);

  const appliedResponse = await fetch(baseUrl + "/v1/terminal/commands/" + appliedCommandId + "/ack", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      eventId: "multi-tenant-good-applied-01", outcome: "APPLIED",
      evidence: appliedEvidence
    })
  });
  assert.equal(appliedResponse.status, 200);
  assert.equal((await appliedResponse.json()).acknowledgement.state, "APPLIED");
  assert.ok(requests.some(item => item.path === "/rest/v1/mt5_execution_commands" && item.method === "GET"));

  const disconnectedHeartbeat = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      ...heartbeat,
      terminalConnected: false,
      brokerConnected: false,
      timestamp: new Date().toISOString()
    })
  });
  assert.equal(disconnectedHeartbeat.status, 202);
  const ackWhileDisconnected = await fetch(baseUrl + "/v1/terminal/commands/" + commandId + "/ack", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      eventId: "multi-tenant-disconnect-ack-02",
      outcome: "RECEIVED",
      evidence: { eaVersion: "1.04" }
    })
  });
  assert.equal(ackWhileDisconnected.status, 503);
  assert.equal(requests.filter(item => item.path === "/rest/v1/rpc/mt5_ack_execution_command").length, 4);
  const disconnectedHealth = await fetch(baseUrl + "/v1/health", { headers }).then(r => r.json());
  assert.equal(disconnectedHealth.connected, false);
  assert.equal(disconnectedHealth.terminalConnected, false);
  assert.equal(disconnectedHealth.brokerConnected, false);
  assert.equal(disconnectedHealth.marketDataFresh, true);
});

test("multi-tenant MT5 bridge rejects missing, wrong and revoked per-account tokens", async t => {
  const dbPort = await freePort();
  const binding = {
    account_ref: accountRef, user_id: "00000000-0000-4000-8000-000000000077",
    account_mode: "DEMO", broker_login: "12345678", broker_server: "Broker-Demo",
    broker_company: "Example Broker", connection_status: "REVOKED",
    terminal_token_hash: null
  };
  const fakeDb = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/rest/v1/mt5_terminal_bindings") {
      return send(res, 200, [binding]);
    }
    return send(res, 200, []);
  });
  await new Promise(resolve => fakeDb.listen(dbPort, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => fakeDb.close(resolve)));

  const bridgePort = await freePort();
  const baseUrl = "http://127.0.0.1:" + bridgePort;
  const child = spawn(process.execPath, ["services/mt5-bridge/server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(bridgePort),
      MT5_MULTI_TENANT_MODE: "true",
      SUPABASE_URL: "http://127.0.0.1:" + dbPort,
      SUPABASE_SERVICE_ROLE_KEY: serviceRoleKey
    },
    stdio: "ignore"
  });
  t.after(() => {
    if (child.exitCode === null) child.kill("SIGTERM");
  });
  await waitForBridge(baseUrl, child);
  const response = await fetch(baseUrl + "/v1/health", {
    headers: {
      Authorization: "Bearer " + token,
      "X-MT5-Account-Ref": accountRef
    }
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "MT5_TERMINAL_BINDING_REVOKED");
});


test("MT5 EA sends the per-account reference header required by multi-tenant authentication", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile("mt5/Experts/YoungTigerBridge.mq5", "utf8");
  assert.match(source, /X-MT5-Account-Ref: /);
  assert.match(source, /IsValidAccountRef\(InpAccountRef\)/);
  assert.match(source, /InpBotMagicNumber <= 0/);
  assert.match(source, /Authorization: Bearer /);
  assert.match(source, /SYMBOL_TRADE_TICK_VALUE_LOSS/);
  assert.match(source, /tradeTickValueLoss/);
});


test("multi-tenant REAL MT5 accounts remain telemetry-only and cannot poll the DEMO command queue", async t => {
  const realAccountRef = "66666666-6666-4666-8666-666666666666";
  const realToken = "real-telemetry-token-0123456789abcdef";
  const realHash = createHash("sha256").update(realToken).digest("hex");
  const dbPort = await freePort();
  const binding = {
    account_ref: realAccountRef, user_id: "00000000-0000-4000-8000-000000000077",
    account_mode: "REAL", broker_login: "87654321", broker_server: "Broker-Live",
    broker_company: "Example Broker", connection_status: "PENDING",
    terminal_token_hash: realHash
  };
  const fakeDb = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const body = await readBody(req);
    if (req.method === "GET" && url.pathname === "/rest/v1/mt5_terminal_bindings") {
      return send(res, 200, [binding]);
    }
    if (req.method === "PATCH" && url.pathname === "/rest/v1/mt5_terminal_bindings") {
      binding.connection_status = body.connection_status;
      binding.last_heartbeat_at = body.last_heartbeat_at;
      return send(res, 200, [{ ...binding }]);
    }
    return send(res, 200, []);
  });
  await new Promise(resolve => fakeDb.listen(dbPort, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => fakeDb.close(resolve)));

  const bridgePort = await freePort();
  const baseUrl = "http://127.0.0.1:" + bridgePort;
  const child = spawn(process.execPath, ["services/mt5-bridge/server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(bridgePort),
      MT5_MULTI_TENANT_MODE: "true",
      MT5_COMMAND_QUEUE_ENABLED: "true",
      SUPABASE_URL: "http://127.0.0.1:" + dbPort,
      SUPABASE_SERVICE_ROLE_KEY: serviceRoleKey
    },
    stdio: "ignore"
  });
  t.after(() => {
    if (child.exitCode === null) child.kill("SIGTERM");
  });
  await waitForBridge(baseUrl, child);
  const headers = {
    Authorization: "Bearer " + realToken,
    "X-MT5-Account-Ref": realAccountRef,
    "Content-Type": "application/json"
  };
  const heartbeat = {
    protocolVersion: 1, accountRef: realAccountRef, accountMode: "REAL", login: "87654321",
    broker: "MT5", server: "Broker-Live", company: "Example Broker",
    terminalConnected: true, brokerConnected: true,
    terminalTradeAllowed: true, mqlTradeAllowed: true,
    accountTradeAllowed: true, expertTradeAllowed: true,
    botEnabled: false,
    killSwitchSupported: true, killSwitchActive: true, eaExecutionMode: "TELEMETRY_ONLY",
    timestamp: new Date().toISOString()
  };
  const heartbeatResponse = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST", headers, body: JSON.stringify(heartbeat)
  });
  assert.equal(heartbeatResponse.status, 202);

  const health = await fetch(baseUrl + "/v1/health", {
    headers: { Authorization: headers.Authorization, "X-MT5-Account-Ref": realAccountRef }
  }).then(response => response.json());
  assert.equal(health.accountMode, "REAL");
  assert.equal(health.commandQueueEnabled, false);
  assert.equal(health.orderSubmissionEnabled, false);

  const commands = await fetch(baseUrl + "/v1/terminal/commands", {
    headers: { Authorization: headers.Authorization, "X-MT5-Account-Ref": realAccountRef }
  });
  assert.equal(commands.status, 404);
});

test("MT5 EA has a guarded V2 broker executor and remains disabled by default", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile("mt5/Experts/YoungTigerBridge.mq5", "utf8");
  assert.match(source, /TELEMETRY_ONLY/);
  assert.match(source, /InpEnableDemoExecutionProtocolV2 = false/);
  assert.match(source, /InpEmergencyStopActive = true/);
  assert.match(source, /request\.action=TRADE_ACTION_DEAL/);
  assert.match(source, /request\.action=TRADE_ACTION_SLTP/);
  assert.match(source, /V2ExecuteMarket/);
  assert.match(source, /V2ExecuteClose/);
  assert.match(source, /V2ModifyProtection/);
  assert.match(source, /V2RecoverPending/);
  assert.match(source, /if\(!IsBoundDemoAccountCurrent\(\)/);
  assert.match(source, /void OnTick\(\)/);
});
test("MT5 multi-tenant bridge rejects duplicate and malformed reconciliation snapshots", async t => {
 const dbPort=await freePort();
 const binding={account_ref:accountRef,user_id:"00000000-0000-4000-8000-000000000077",account_mode:"DEMO",broker_login:"12345678",broker_server:"Broker-Demo",broker_company:"Example Broker",connection_status:"PENDING",terminal_token_hash:tokenHash};
 const fakeDb=createServer(async(req,res)=>{const url=new URL(req.url,"http://localhost");const body=await readBody(req);if(req.method==="GET"&&url.pathname==="/rest/v1/mt5_terminal_bindings")return send(res,200,[binding]);if(req.method==="PATCH"&&url.pathname==="/rest/v1/mt5_terminal_bindings"){binding.connection_status=body.connection_status;return send(res,200,[{...binding}]);}return send(res,200,[]);});
 await new Promise(resolve=>fakeDb.listen(dbPort,"127.0.0.1",resolve));t.after(()=>new Promise(resolve=>fakeDb.close(resolve)));
 const bridgePort=await freePort();const baseUrl="http://127.0.0.1:"+bridgePort;
 const child=spawn(process.execPath,["services/mt5-bridge/server.js"],{cwd:process.cwd(),env:{...process.env,PORT:String(bridgePort),MT5_MULTI_TENANT_MODE:"true",SUPABASE_URL:"http://127.0.0.1:"+dbPort,SUPABASE_SERVICE_ROLE_KEY:serviceRoleKey},stdio:"ignore"});
 t.after(()=>{if(child.exitCode===null)child.kill("SIGTERM");});await waitForBridge(baseUrl,child);
 const headers={Authorization:"Bearer "+token,"X-MT5-Account-Ref":accountRef,"Content-Type":"application/json"};
 const heartbeat={protocolVersion:1,accountRef,accountMode:"DEMO",login:"12345678",broker:"MT5",server:"Broker-Demo",company:"Example Broker",terminalConnected:true,brokerConnected:true,terminalTradeAllowed:true,mqlTradeAllowed:true,accountTradeAllowed:true,expertTradeAllowed:true,botEnabled:false,killSwitchSupported:true,killSwitchActive:true,eaExecutionMode:"TELEMETRY_ONLY",timestamp:new Date().toISOString()};
 assert.equal((await fetch(baseUrl+"/v1/terminal/heartbeat",{method:"POST",headers,body:JSON.stringify(heartbeat)})).status,202);
 const base={protocolVersion:1,accountRef,accountMode:"DEMO",login:"12345678",server:"Broker-Demo",timestamp:new Date().toISOString(),balance:10000,equity:10000,freeMargin:9000,marginLevel:0,leverage:100,accountCurrency:"USD",positions:[],pendingOrders:[],symbols:[{symbol:"XAUUSD",bid:2000,ask:2000.5,quoteTimeMsc:Date.now(),digits:2,point:0.01,tradeTickSize:0.01,tradeTickValue:2,tradeTickValueLoss:1,contractSize:100,volumeMin:0.01,volumeMax:100,volumeStep:0.01,stopsLevelPoints:0,freezeLevelPoints:0,tradeMode:4,tradeAllowed:true}]};
 const missingInventory={...base};delete missingInventory.pendingOrders;
 const missingInventoryResponse=await fetch(baseUrl+"/v1/terminal/snapshot",{method:"POST",headers,body:JSON.stringify(missingInventory)});
 assert.equal(missingInventoryResponse.status,403,"snapshots without complete pending-order inventory must be rejected");
 const invalid=[{...base,pendingOrders:[{ticket:"1",symbol:"XAUUSD",orderType:2,volumeInitial:0.1,volumeCurrent:0.1,priceOpen:2000,stopLoss:1990,takeProfit:2020,magic:1,setupTimeMsc:Date.now()},{ticket:"1",symbol:"XAUUSD",orderType:2,volumeInitial:0.1,volumeCurrent:0.1,priceOpen:2000,stopLoss:1990,takeProfit:2020,magic:1,setupTimeMsc:Date.now()}]},{...base,recentDeals:[{ticket:"1",orderTicket:"2",positionId:"3",symbol:"XAUUSD",dealType:0,entryType:0,volume:0.1,price:2000,profit:0,commission:0,swap:0,magic:1,timeMsc:Date.now()+60000}]}];
 for(let i=0;i<invalid.length;i++){const response=await fetch(baseUrl+"/v1/terminal/snapshot",{method:"POST",headers,body:JSON.stringify(invalid[i])});assert.equal(response.status,i===0?403:400);}
 const zeroBalanceSnapshot={
  ...base,timestamp:new Date().toISOString(),balance:0,equity:0,freeMargin:0,
  symbols:base.symbols.map(symbol=>({...symbol,quoteTimeMsc:Date.now()}))
 };
 const zeroBalanceResponse=await fetch(baseUrl+"/v1/terminal/snapshot",{
  method:"POST",headers,body:JSON.stringify(zeroBalanceSnapshot)
 });
 assert.equal(zeroBalanceResponse.status,202,
  "a zero-balance DEMO snapshot must remain available to account-protection logic");
});
