import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("MT5 bridge advertises the exact v2 mode only behind its explicit DEMO switch", async () => {
  const source = await readFile(new URL("../mt5/Experts/YoungTigerBridge.mq5", import.meta.url), "utf8");
  assert.match(source, /input bool\s+InpEnableDemoExecutionProtocolV2\s*=\s*false;/);
  assert.match(source, /InpEnableDemoExecutionProtocolV2\s*\?\s*"DEMO_EXECUTION_V2"/);
  assert.match(source, /"DEMO_CONTROL_V1"\s*:\s*"TELEMETRY_ONLY"/);
  assert.match(source, /CurrentAccountMode\(\)\s*!=\s*"DEMO"/);
  assert.match(source, /InpEmergencyStopActive = true/);
  assert.match(source, /PollDemoExecutionCommandsV2/);
  assert.match(source, /V2RecoverPending/);
});

test("v2 handshake does not silently enable v1 controls or broker execution", async () => {
  const source = await readFile(new URL("../mt5/Experts/YoungTigerBridge.mq5", import.meta.url), "utf8");
  assert.match(source, /input bool\s+InpEnableDemoCommandControl\s*=\s*false;/);
  assert.match(source, /input bool\s+InpEnableDemoExecutionProtocolV2\s*=\s*false;/);
  assert.match(source, /void OnTimer\(\)[\s\S]*PollDemoCommands\(\);[\s\S]*PollDemoExecutionCommandsV2\(\);[\s\S]*ManageBotPositionProtection\(\);[\s\S]*PublishSnapshot\(\);/);
  assert.doesNotMatch(source, /InpEnableDemoExecutionProtocolV2\s*=\s*true/);
});
