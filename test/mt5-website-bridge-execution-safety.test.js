import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const bridgeUrl = new URL("../mt5/Experts/YoungTigerBridge.mq5", import.meta.url);
const serverUrl = new URL("../services/mt5-bridge/multi-tenant-server.js", import.meta.url);

test("website bridge remains fail-closed until v2 broker executor is integrated", async () => {
  const source = await readFile(bridgeUrl, "utf8");
  assert.match(source, /InpEnableDemoExecutionProtocolV2\s*=\s*false/);
  // The bridge may only issue the protective SL/TP mutation at this stage.
  const orderSendCalls = [...source.matchAll(/OrderSend\s*\(\s*request\s*,\s*result\s*\)/g)];
  assert.ok(orderSendCalls.length > 0, "expected existing protective order modification");
  for (const match of orderSendCalls) {
    const prefix = source.slice(Math.max(0, match.index - 1200), match.index);
    assert.match(prefix, /request\.action\s*=\s*TRADE_ACTION_SLTP/);
    assert.doesNotMatch(prefix, /request\.action\s*=\s*TRADE_ACTION_DEAL/);
  }
  assert.doesNotMatch(source, /request\.action\s*=\s*TRADE_ACTION_DEAL/);
});

test("server v2 queue requires explicit protocol, DEMO binding and fresh connected heartbeat", async () => {
  const source = await readFile(serverUrl, "utf8");
  const route = source.slice(source.indexOf('path === "/v2/terminal/execution-commands.txt"'));
  assert.match(route, /!commandQueueEnabled\s*\|\|\s*!executionCommandProtocolV2Enabled/);
  assert.match(route, /binding\.accountMode\s*!==\s*"DEMO"/);
  assert.match(route, /eaExecutionMode\s*!==\s*"DEMO_EXECUTION_V2"/);
  assert.match(route, /heartbeatIsCurrent\(accountState, binding\)/);
  assert.match(route, /terminalConnected\s*!==\s*true/);
  assert.match(route, /brokerConnected\s*!==\s*true/);
});

test("website bridge v2 execution switch is not enabled by default or coupled to v1 controls", async () => {
  const source = await readFile(bridgeUrl, "utf8");
  assert.match(source, /InpEnableDemoCommandControl\s*=\s*false/);
  assert.match(source, /InpEnableDemoExecutionProtocolV2\s*=\s*false/);
  assert.match(source, /InpEnableDemoExecutionProtocolV2\s*\?\s*"DEMO_EXECUTION_V2"/);
});
