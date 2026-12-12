import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import net from "node:net";

const token = "mt5-bridge-command-test-token-long-enough";
const serviceRoleKey = "supabase-service-role-test-key";
const accountRef = "22222222-2222-4222-8222-222222222223";
const commandId = "22222222-2222-4222-8222-222222222222";
const userId = "00000000-0000-4000-8000-000000000074";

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
    if (child.exitCode !== null) throw new Error("MT5 bridge exited before becoming ready.");
    try {
      const response = await fetch(baseUrl + "/v1/health", {
        headers: { Authorization: "Bearer " + token }
      });
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error("MT5 command bridge did not become ready.");
}

test("MT5 DEMO bridge persists exact terminal binding, polls durable commands and acknowledges safely", async t => {
  const dbPort = await freePort();
  const dbRequests = [];
  const binding = {
    account_ref: accountRef, user_id: userId, account_mode: "DEMO",
    broker_login: "12345678", broker_server: "Broker-Demo",
    broker_company: "Example Broker", connection_status: "PENDING"
  };
  const fakeDb = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const body = await readBody(req);
    dbRequests.push({ method: req.method, path: url.pathname, body });
    if (req.method === "GET" && url.pathname === "/rest/v1/mt5_terminal_bindings") {
      return send(res, 200, [binding]);
    }
    if (req.method === "PATCH" && url.pathname === "/rest/v1/mt5_terminal_bindings") {
      binding.connection_status = body.connection_status;
      binding.last_heartbeat_at = body.last_heartbeat_at;
      return send(res, 200, [{ ...binding }]);
    }
    if (req.method === "POST" && url.pathname === "/rest/v1/rpc/mt5_claim_execution_commands") {
      return send(res, 200, [{
        id: commandId, account_ref: accountRef, account_mode: "DEMO",
        command_type: "STOP_BOT", client_order_id: null,
        idempotency_key: "idempotency-stop-bot-0001",
        payload: { reason: "user-stop" }, state: "DELIVERED",
        expires_at: new Date(Date.now() + 30_000).toISOString(),
        delivery_attempts: 1
      }]);
    }
    if (req.method === "POST" && url.pathname === "/rest/v1/rpc/mt5_ack_execution_command") {
      return send(res, 200, {
        id: body.p_command_id, account_ref: body.p_account_ref,
        account_mode: "DEMO", state: "ACKNOWLEDGED",
        terminal_event_id: body.p_event_id
      });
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
      MT5_BRIDGE_API_TOKEN: token,
      MT5_EXPECTED_ACCOUNT_REF: accountRef,
      MT5_EXPECTED_LOGIN: "12345678",
      MT5_EXPECTED_SERVER: "Broker-Demo",
      MT5_EXPECTED_COMPANY: "Example Broker",
      MT5_EXPECTED_ACCOUNT_MODE: "DEMO",
      MT5_COMMAND_QUEUE_ENABLED: "true",
      MT5_TERMINAL_COMMAND_PROTOCOL_ENABLED: "true",
      SUPABASE_URL: "http://127.0.0.1:" + dbPort,
      SUPABASE_SERVICE_ROLE_KEY: serviceRoleKey
    },
    stdio: "ignore"
  });
  t.after(() => {
    if (child.exitCode === null) child.kill("SIGTERM");
  });
  await waitForBridge(baseUrl, child);
  const auth = { Authorization: "Bearer " + token };
  const commandsBeforeHeartbeat = await fetch(baseUrl + "/v1/terminal/commands", { headers: auth });
  assert.equal(commandsBeforeHeartbeat.status, 503);

  const heartbeat = {
    protocolVersion: 1, accountRef, accountMode: "DEMO", login: "12345678",
    broker: "MT5", server: "Broker-Demo", company: "Example Broker",
    terminalConnected: true, brokerConnected: true,
    terminalTradeAllowed: true, mqlTradeAllowed: true,
    accountTradeAllowed: true, expertTradeAllowed: true,
    botEnabled: false,
    killSwitchActive: true, killSwitchSupported: true, eaExecutionMode: "DEMO_CONTROL_V1",
    timestamp: new Date().toISOString()
  };
  const heartbeatResponse = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify(heartbeat)
  });
  assert.equal(heartbeatResponse.status, 202);
  assert.equal(binding.connection_status, "CONNECTED");

  const commandsResponse = await fetch(baseUrl + "/v1/terminal/commands", { headers: auth });
  assert.equal(commandsResponse.status, 200);
  const commands = await commandsResponse.json();
  assert.equal(commands.accountRef, accountRef);
  assert.equal(commands.accountMode, "DEMO");
  assert.equal(commands.orderSubmissionEnabled, false);
  assert.equal(commands.commands.length, 1);
  assert.equal(commands.commands[0].id, commandId);
  assert.equal(commands.commands[0].commandType, "STOP_BOT");

  const ackResponse = await fetch(baseUrl + "/v1/terminal/commands/" + commandId + "/ack", {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({
      eventId: "terminal-event-ack-0001",
      outcome: "RECEIVED",
      evidence: { terminalBuild: "1.03" }
    })
  });
  assert.equal(ackResponse.status, 200);
  const ack = await ackResponse.json();
  assert.equal(ack.acknowledgement.state, "ACKNOWLEDGED");
  assert.ok(dbRequests.some(item => item.path === "/rest/v1/mt5_terminal_bindings" && item.method === "PATCH"));
  assert.ok(dbRequests.some(item => item.path === "/rest/v1/rpc/mt5_claim_execution_commands"));
  assert.ok(dbRequests.some(item => item.path === "/rest/v1/rpc/mt5_ack_execution_command"));

  const disconnectedHeartbeat = await fetch(baseUrl + "/v1/terminal/heartbeat", {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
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
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({
      eventId: "terminal-event-disconnect-0002",
      outcome: "RECEIVED",
      evidence: { terminalBuild: "1.03" }
    })
  });
  assert.equal(ackWhileDisconnected.status, 503);
  assert.equal(dbRequests.filter(item => item.path === "/rest/v1/rpc/mt5_ack_execution_command").length, 1);
});

test("MT5 command queue is refused for REAL bridge instances at startup", async () => {
  const port = await freePort();
  const child = spawn(process.execPath, ["services/mt5-bridge/server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      MT5_BRIDGE_API_TOKEN: token,
      MT5_EXPECTED_ACCOUNT_REF: accountRef,
      MT5_EXPECTED_LOGIN: "12345678",
      MT5_EXPECTED_SERVER: "Broker-Live",
      MT5_EXPECTED_ACCOUNT_MODE: "REAL",
      MT5_COMMAND_QUEUE_ENABLED: "true",
      SUPABASE_URL: "https://db.example.test",
      SUPABASE_SERVICE_ROLE_KEY: serviceRoleKey
    },
    stdio: "ignore"
  });
  const exitCode = await new Promise(resolve => {
    child.once("exit", code => resolve(code));
    setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGTERM");
    }, 500);
  });
  assert.notEqual(exitCode, 0);
});


test("legacy MT5 bridge refuses command polling and acknowledgements until terminal protocol is enabled", async t => {
  const port = await freePort();
  const child = spawn(process.execPath, ["services/mt5-bridge/server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      MT5_BRIDGE_API_TOKEN: token,
      MT5_EXPECTED_ACCOUNT_REF: accountRef,
      MT5_EXPECTED_LOGIN: "12345678",
      MT5_EXPECTED_SERVER: "Broker-Demo",
      MT5_EXPECTED_ACCOUNT_MODE: "DEMO",
      MT5_COMMAND_QUEUE_ENABLED: "true",
      MT5_TERMINAL_COMMAND_PROTOCOL_ENABLED: "false",
      SUPABASE_URL: "https://db.example.test",
      SUPABASE_SERVICE_ROLE_KEY: serviceRoleKey
    },
    stdio: "ignore"
  });
  t.after(() => {
    if (child.exitCode === null) child.kill("SIGTERM");
  });
  const baseUrl = "http://127.0.0.1:" + port;
  await waitForBridge(baseUrl, child);
  const headers = { Authorization: "Bearer " + token };
  const commands = await fetch(baseUrl + "/v1/terminal/commands", { headers });
  assert.equal(commands.status, 404);
  assert.equal((await commands.json()).error, "MT5_COMMAND_QUEUE_DISABLED");

  const acknowledgement = await fetch(baseUrl + "/v1/terminal/commands/" + commandId + "/ack", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      eventId: "legacy-terminal-ack-000001",
      outcome: "RECEIVED",
      evidence: { terminalBuild: "telemetry-only" }
    })
  });
  assert.equal(acknowledgement.status, 404);
  assert.equal((await acknowledgement.json()).error, "MT5_COMMAND_QUEUE_DISABLED");
});
