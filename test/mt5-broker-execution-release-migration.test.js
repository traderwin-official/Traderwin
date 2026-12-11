import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const migration = await readFile(
  new URL("../supabase/migrations/202612110001_mt5_server_verified_execution_ack.sql", import.meta.url),
  "utf8"
);
const bridge = await readFile(new URL("../services/mt5-bridge/multi-tenant-server.js", import.meta.url), "utf8");
const deliveryGate = await readFile(
  new URL("../supabase/migrations/202612080001_mt5_stop_only_until_order_executor.sql", import.meta.url),
  "utf8"
);

test("MT5 order APPLIED state requires server-injected broker evidence verification", () => {
  assert.match(migration, /v_evidence->>'brokerEvidenceVerified'\s*=\s*'true'/i);
  assert.match(migration, /v_evidence->>'brokerConfirmed'\s*=\s*'true'/i);
  assert.match(migration, /v_evidence->>'terminalStatus'\s*=\s*'CONFIRMED'/i);
  assert.match(migration, /event_type in \('RECEIVED','APPLIED','REJECTED','UNKNOWN'\)/i);
  assert.match(migration, /'PLACE_MARKET_ORDER','CLOSE_POSITION','MODIFY_PROTECTION'/i);
  assert.match(migration, /auth\.role\(\).*service_role/is);
});

test("MT5 queue delivery remains STOP-only until the terminal executor is reviewed", () => {
  assert.match(deliveryGate, /c\.command_type\s*=\s*'STOP_BOT'/i);
  assert.doesNotMatch(deliveryGate, /c\.command_type\s+in\s*\([^)]*PLACE_MARKET_ORDER/is);
});

test("MT5 v2 delivery has an independent disabled-by-default feature gate and terminal handshake", () => {
  assert.match(bridge, /executionCommandProtocolV2Enabled = false/);
  assert.match(bridge, /MT5_EXECUTION_COMMAND_PROTOCOL_V2_ENABLED === "true"/);
  assert.match(bridge, /eaExecutionMode === "DEMO_EXECUTION_V2"/);
  assert.match(bridge, /\/v2\/terminal\/execution-commands\.txt/);
  assert.ok(bridge.includes("const executionAckMatch = path.match("));
  assert.match(bridge, /orderSubmissionEnabled: false/);
});

test("v2 outbox claim is DEMO-only, fresh-heartbeat fenced and does not change the v1 STOP gate", () => {
  assert.match(migration, /function public\.mt5_claim_broker_execution_commands/i);
  assert.match(migration, /c\.command_type in \('PLACE_MARKET_ORDER','CLOSE_POSITION','MODIFY_PROTECTION'\)/i);
  assert.match(migration, /b\.last_heartbeat_at >= v_now - interval '5 seconds'/i);
  assert.match(migration, /for update of c skip locked/i);
  assert.match(migration, /c\.state in \('QUEUED','DELIVERED'\)/i);
  assert.match(migration, /delivery_attempts = c\.delivery_attempts \+ 1/i);
  assert.match(migration, /c\.delivery_attempts < 20/i);
  assert.match(migration, /revoke all on function public\.mt5_claim_broker_execution_commands/i);
  assert.match(deliveryGate, /c\.command_type = 'STOP_BOT'/i);
});
