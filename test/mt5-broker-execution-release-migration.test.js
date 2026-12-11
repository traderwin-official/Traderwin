import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const migration = await readFile(
  new URL("../supabase/migrations/202612110001_mt5_server_verified_execution_ack.sql", import.meta.url),
  "utf8"
);
const deliveryGate = await readFile(
  new URL("../supabase/migrations/202612080001_mt5_stop_only_until_order_executor.sql", import.meta.url),
  "utf8"
);

test("MT5 order APPLIED state requires server-injected broker evidence verification", () => {
  assert.match(migration, /v_evidence->>'brokerEvidenceVerified'\s*=\s*'true'/i);
  assert.match(migration, /v_evidence->>'brokerConfirmed'\s*=\s*'true'/i);
  assert.match(migration, /v_evidence->>'terminalStatus'\s*=\s*'CONFIRMED'/i);
  assert.match(migration, /'PLACE_MARKET_ORDER','CLOSE_POSITION','MODIFY_PROTECTION'/i);
  assert.match(migration, /auth\.role\(\).*service_role/is);
});

test("MT5 queue delivery remains STOP-only until the terminal executor is reviewed", () => {
  assert.match(deliveryGate, /c\.command_type\s*=\s*'STOP_BOT'/i);
  assert.doesNotMatch(deliveryGate, /c\.command_type\s+in\s*\([^)]*PLACE_MARKET_ORDER/is);
});
