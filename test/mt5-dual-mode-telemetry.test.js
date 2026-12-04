import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import { readFile } from "node:fs/promises";

const token = "mode-isolated-bridge-test-token-123456";
const accountRef = "mt5-real-readonly-link";
const login = "76543210";

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitForServer(baseUrl, child) {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error("MT5 bridge exited before ready.");
    try {
      const response = await fetch(baseUrl + "/v1/health", {
        headers: { Authorization: "Bearer " + token }
      });
      if (response.status === 200) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error("MT5 bridge did not become ready.");
}

test("MT5 bridge can verify a REAL account in read-only mode without enabling orders", async t => {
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
      MT5_EXPECTED_SERVER: "FxPro-MT5",
      MT5_EXPECTED_COMPANY: "FxPro",
      MT5_EXPECTED_ACCOUNT_MODE: "REAL"
    },
    stdio: "ignore"
  });
  t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });
  await waitForServer(baseUrl, child);

  const auth = { Authorization: "Bearer " + token };
  const jsonHeaders = { ...auth, "Content-Type": "application/json" };
  const wrongMode = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST", headers: jsonHeaders,
    body: JSON.stringify({
      protocolVersion: 1, accountRef, accountMode: "DEMO", login,
      broker: "MT5", server: "FxPro-MT5", company: "FxPro",
      terminalConnected: true, brokerConnected: true,
      terminalTradeAllowed: true, mqlTradeAllowed: true,
      accountTradeAllowed: true, expertTradeAllowed: true,
      botEnabled: false,
      killSwitchActive: true, killSwitchSupported: true, eaExecutionMode: "TELEMETRY_ONLY",
      timestamp: new Date().toISOString()
    })
  });
  assert.equal(wrongMode.status, 403);

  const heartbeat = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST", headers: jsonHeaders,
    body: JSON.stringify({
      protocolVersion: 1, accountRef, accountMode: "REAL", login,
      broker: "MT5", server: "FxPro-MT5", company: "FxPro",
      terminalConnected: true, brokerConnected: true,
      terminalTradeAllowed: true, mqlTradeAllowed: true,
      accountTradeAllowed: true, expertTradeAllowed: true,
      botEnabled: false,
      killSwitchActive: true, killSwitchSupported: true, eaExecutionMode: "TELEMETRY_ONLY",
      timestamp: new Date().toISOString()
    })
  });
  assert.equal(heartbeat.status, 202);
  assert.equal((await heartbeat.json()).accountMode, "REAL");

  const now = Date.now();
  const snapshot = await fetch(baseUrl + "/v1/terminal/snapshot", {
    method: "POST", headers: jsonHeaders,
    body: JSON.stringify({
      protocolVersion: 1, accountRef, accountMode: "REAL", login, server: "FxPro-MT5",
      timestamp: new Date(now).toISOString(), accountCurrency: "USD",
      balance: 5000, equity: 5000, margin: 0, freeMargin: 5000,
      marginLevel: 0, leverage: 100, positions: [], pendingOrders: [],
      symbols: [{
        symbol: "XAUUSD", digits: 2, point: 0.01, tradeTickSize: 0.01,
        tradeTickValue: 2,
    tradeTickValueLoss: 1, contractSize: 100, volumeMin: 0.01, volumeMax: 50,
        volumeStep: 0.01, stopsLevelPoints: 20, freezeLevelPoints: 10,
        tradeMode: 4, currencyBase: "XAU", currencyProfit: "USD",
        currencyMargin: "USD", bid: 2650, ask: 2650.2,
        quoteTimeMsc: now, tradeAllowed: true
      }]
    })
  });
  assert.equal(snapshot.status, 202);

  const health = await fetch(baseUrl + "/v1/health", { headers: auth }).then(r => r.json());
  assert.equal(health.mode, "REAL_TELEMETRY_ONLY");
  assert.equal(health.connected, true);
  assert.equal(health.orderSubmissionEnabled, false);

  const portfolio = await fetch(baseUrl + "/v1/accounts/" + accountRef + "/portfolio", {
    headers: auth
  });
  assert.equal(portfolio.status, 200);
  const data = await portfolio.json();
  assert.equal(data.accountMode, "REAL");
  assert.equal(data.connected, true);
  assert.equal(data.emergency.killSwitchSupported, true);
  assert.equal(data.emergency.killSwitchActive, true);

  const order = await fetch(baseUrl + "/v1/accounts/" + accountRef + "/orders", {
    method: "POST", headers: jsonHeaders, body: JSON.stringify({ symbol: "XAUUSD", volume: 0.01 })
  });
  assert.equal(order.status, 404);
});

test("shared MT5 EA detects both account modes but has no broker order functions", async () => {
  const source = await readFile("mt5/Experts/YoungTigerBridge.mq5", "utf8");
  assert.match(source, /ACCOUNT_TRADE_MODE_DEMO/);
  assert.match(source, /ACCOUNT_TRADE_MODE_REAL/);
  assert.match(source, /CurrentAccountMode\(\)/);
  assert.match(source, /TELEMETRY_ONLY/);
  assert.match(source, /string BuildBrokerDayHistorySnapshot\(\)/);
  assert.match(source, /HistorySelect\(dayStartServer,serverNow\)/);
  assert.match(source, /total>250/);
  assert.match(source, /\\"brokerDayHistory\\":%s/);
  assert.match(source, /declaredDealCount/);
  assert.match(source, /else if\(ch < 32\) out \+= StringFormat\("\\\\u%04X"/);
  assert.match(source, /else if\(ch == 8\) out \+= "\\\\b"/);
  assert.match(source, /else if\(ch == 12\) out \+= "\\\\f"/);
  assert.match(source, /request\.action=TRADE_ACTION_SLTP/);
  assert.match(source, /PositionGetDouble\(POSITION_SWAP\)/);
  assert.match(source, /g_snapshot_inventory_complete = false;[\s\S]*pending-order row has unreadable broker fields/);
  assert.match(source, /currentVolume > initialVolume/);
  assert.match(source, /double netFloatingProfit=floatingProfit\+floatingSwap/);
  assert.doesNotMatch(source, /TRADE_ACTION_DEAL|TRADE_ACTION_PENDING/);
  assert.doesNotMatch(source, /\bCTrade\b/);
  assert.doesNotMatch(source, /\bPositionClose\s*\(/);
  assert.doesNotMatch(source, /\bPositionModify\s*\(/);
});
