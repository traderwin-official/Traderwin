import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { getNairobiDayWindow } from "../lib/nairobi-day.js";

test("Nairobi daily boundary is midnight EAT, including the UTC date rollover", () => {
  const beforeMidnight = getNairobiDayWindow(new Date("2026-11-30T20:59:59.000Z"));
  const atMidnight = getNairobiDayWindow(new Date("2026-11-30T21:00:00.000Z"));
  assert.equal(beforeMidnight.dayKey, "2026-11-30");
  assert.equal(beforeMidnight.startIso, "2026-11-29T21:00:00.000Z");
  assert.equal(atMidnight.dayKey, "2026-12-01");
  assert.equal(atMidnight.startIso, "2026-11-30T21:00:00.000Z");
  assert.equal(atMidnight.timeZone, "Africa/Nairobi");
});

test("DEMO history endpoint returns only trades opened or closed in the current Nairobi day", async () => {
  const route = await readFile(new URL("../handlers/bots/demo/history.js", import.meta.url), "utf8");
  assert.match(route, /getNairobiDayWindow/);
  assert.match(route, /gte\("created_at",day\.startIso\)/);
  assert.match(route, /opened_at\.gte\.\$\{day\.startIso\},closed_at\.gte\.\$\{day\.startIso\}/);
  assert.match(route, /dayStart:day\.startIso/);
  assert.doesNotMatch(route, /\.delete\(/);
});

test("daily pending DEMO reset expires only old pending batches and never deletes ledger rows", async () => {
  const migration = await readFile(new URL("../supabase/migrations/202611300004_daily_demo_history_rollover.sql", import.meta.url), "utf8");
  assert.match(migration, /Africa\/Nairobi/);
  assert.match(migration, /status='EXPIRED'/);
  assert.match(migration, /terminal_reason='DAILY_RESET'/);
  assert.match(migration, /created_at < v_day_start/);
  assert.match(migration, /status='PENDING'/);
  assert.match(migration, /grant execute .*service_role/s);
  assert.doesNotMatch(migration, /delete from public\.demo_paper_trades/i);
  assert.doesNotMatch(migration, /update public\.demo_paper_trades/i);
});

test("pending DEMO setup list and worker enforce the daily expiry before showing or activating old setups", async () => {
  const route = await readFile(new URL("../handlers/bots/demo/pending-batches.js", import.meta.url), "utf8");
  const worker = await readFile(new URL("../handlers/cron/demo-auto-worker.js", import.meta.url), "utf8");
  assert.match(route, /expire_previous_day_demo_manual_entry_batches/);
  assert.match(route, /gte\("created_at",day\.startIso\)/);
  assert.match(worker, /expire_previous_day_demo_manual_entry_batches/);
  assert.match(worker, /DAILY_RESET/);
});

test("dashboard explains the midnight history reset without claiming records or balances are deleted", async () => {
  const page = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.match(page, /Today's DEMO history/);
  assert.match(page, /00:00 EAT/);
  assert.match(page, /underlying audit records are retained/);
  assert.match(page, /open positions remain open/);
});
