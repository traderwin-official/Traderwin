import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const delivery = readFileSync(new URL("../lib/standalone-bot-licenses.js", import.meta.url), "utf8");
const migration = readFileSync(new URL("../supabase/migrations/202612020008_bot_license_delivery_recovery.sql", import.meta.url), "utf8");

test("standalone license delivery recovers stale SENDING claims", () => {
  assert.match(delivery, /status:"PENDING",sending_started_at:null,next_attempt_at/);
  assert.ok(delivery.includes('.eq("status","SENDING").or("sending_started_at.is.null,sending_started_at.lt."+staleBefore)'));
  assert.match(delivery, /15\*60\*1000/);
});

test("standalone license email retries use a stable provider idempotency key", () => {
  assert.ok(delivery.includes('"Idempotency-Key":"bot-license-"+row.id'));
  assert.match(delivery, /sending_started_at:new Date\(\)\.toISOString\(\)/);
  assert.match(delivery, /status:"SENT",sending_started_at:null/);
});

test("delivery recovery migration adds a nullable lease timestamp and stale-claim index", () => {
  assert.match(migration, /add column if not exists sending_started_at timestamptz/i);
  assert.match(migration, /where status='SENDING'/i);
});

test("standalone license email provider calls have a bounded network timeout", () => {
  assert.match(delivery, /signal:AbortSignal\.timeout\(15000\)/);
});

test("recovery also catches pre-migration SENDING rows with no lease timestamp", () => {
  assert.ok(delivery.includes("sending_started_at.is.null"));
});
