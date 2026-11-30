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

test("history endpoint starts a new daily view but retains all open positions", async () => {
  const route = await readFile(new URL("../handlers/bots/demo/history.js", import.meta.url), "utf8");
  assert.match(route, /getNairobiDayWindow/);
  assert.match(route, /status\.eq\.OPEN,opened_at\.gte\.\$\{day\.startIso\},closed_at\.gte\.\$\{day\.startIso\}/);
  assert.match(route, /historyScope:"CURRENT_NAIROBI_DAY_WITH_ACTIVE_POSITIONS"/);
  assert.match(route, /dailyRealizedPnl/);
  assert.doesNotMatch(route, /\.delete\(|\.update\(/);
});

test("daily history reset does not expire or cancel pending entries or touch open positions", async () => {
  const pendingRoute = await readFile(new URL("../handlers/bots/demo/pending-batches.js", import.meta.url), "utf8");
  const worker = await readFile(new URL("../handlers/cron/demo-auto-worker.js", import.meta.url), "utf8");
  assert.match(pendingRoute, /demo_manual_entry_batches/);
  assert.doesNotMatch(pendingRoute, /expire_previous_day_demo_manual_entry_batches/);
  assert.doesNotMatch(pendingRoute, /DAILY_RESET/);
  assert.doesNotMatch(worker, /expire_previous_day_demo_manual_entry_batches/);
  assert.doesNotMatch(worker, /DAILY_RESET/);
});

test("dashboard explains the midnight history-only reset and preserves pending/live positions", async () => {
  const page = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.match(page, /Today&#39;s DEMO Trade History/);
  assert.match(page, /00:00 EAT/);
  assert.match(page, /history display resets/);
  assert.match(page, /pending entries and open\/live positions remain active/);
  assert.match(page, /not cancelled, closed, or deleted/);
});
