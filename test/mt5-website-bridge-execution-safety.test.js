import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const bridgeUrl = new URL("../mt5/Experts/YoungTigerBridge.mq5", import.meta.url);
const serverUrl = new URL("../services/mt5-bridge/multi-tenant-server.js", import.meta.url);

test("website bridge V2 broker execution is opt-in, DEMO-only and locally risk-gated", async () => {
  const source = await readFile(bridgeUrl, "utf8");
  assert.match(source, /InpEnableDemoExecutionProtocolV2\s*=\s*false/);
  assert.match(source, /InpEmergencyStopActive\s*=\s*true/);
  assert.match(source, /CurrentAccountMode\(\)\s*!=\s*"DEMO"/);
  assert.match(source, /request\.action\s*=\s*TRADE_ACTION_DEAL/);
  assert.match(source, /request\.action\s*=\s*TRADE_ACTION_SLTP/);
  assert.match(source, /InpBotMagicNumber/);
  assert.match(source, /spread>8\.0/);
  assert.match(source, /AccountInfoDouble\(ACCOUNT_BALANCE\)\*0\.005/);
  assert.match(source, /AccountInfoDouble\(ACCOUNT_BALANCE\)\*0\.02/);
  assert.match(source, /botExposures<15/);
});

test("V2 polling uses the strict parser and authenticated V2 routes", async () => {
  const source = await readFile(bridgeUrl, "utf8");
  assert.match(source, /PollDemoExecutionCommandsV2\(\);/);
  assert.match(source, /\/v2\/terminal\/execution-commands\.txt/);
  assert.ok(source.includes('"/v2/terminal/execution-commands/"+commandId+"/ack"'));
  assert.match(source, /YTExecV2Parse\(line,InpAccountRef,InpBotMagicNumber,cmd\)/);
  assert.match(source, /PostV2Acknowledgement/);
  assert.match(source, /V2ExecuteMarket/);
  assert.match(source, /V2ExecuteClose/);
  assert.match(source, /V2ModifyProtection/);
});

test("ambiguous V2 sends remain journalled PENDING and reconcile broker history before any replay", async () => {
  const source = await readFile(bridgeUrl, "utf8");
  assert.match(source, /g_v2_ledger_file\s*=\s*""/);
  assert.match(source, /\.v2\.ledger/);
  assert.match(source, /YTExecV2JournalAppend\(g_v2_ledger_file,[\s\S]*?"PENDING"/);
  assert.match(source, /if\(!V2RecoverPending\(cmd\)\) return false/);
  assert.match(source, /V2FindHistoryOrder/);
  assert.match(source, /HistoryOrderGetString\(ticket,ORDER_COMMENT\)/);
  assert.match(source, /no automatic retry/i);
});

test("server V2 queue requires explicit protocol, DEMO binding and fresh connected heartbeat", async () => {
  const source = await readFile(serverUrl, "utf8");
  const route = source.slice(source.indexOf('path === "/v2/terminal/execution-commands.txt"'));
  assert.match(route, /!commandQueueEnabled\s*\|\|\s*!executionCommandProtocolV2Enabled/);
  assert.match(route, /binding\.accountMode\s*!==\s*"DEMO"/);
  assert.match(route, /eaExecutionMode\s*!==\s*"DEMO_EXECUTION_V2"/);
  assert.match(route, /heartbeatIsCurrent\(accountState, binding\)/);
  assert.match(route, /terminalConnected\s*!==\s*true/);
  assert.match(route, /brokerConnected\s*!==\s*true/);
});

test("V2 execution remains independently disabled and is not coupled to V1 controls", async () => {
  const source = await readFile(bridgeUrl, "utf8");
  assert.match(source, /InpEnableDemoCommandControl\s*=\s*false/);
  assert.match(source, /InpEnableDemoExecutionProtocolV2\s*=\s*false/);
  assert.match(source, /InpEnableDemoExecutionProtocolV2\s*\?\s*"DEMO_EXECUTION_V2"/);
});
