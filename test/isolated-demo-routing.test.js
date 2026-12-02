import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL("../" + path, import.meta.url), "utf8");

test("website paper DEMO APIs are explicitly retired and cannot fall through to legacy handlers", async () => {
  const router = await read("api/router.js");
  const retired = [
    "/api/bots/demo/close",
    "/api/bots/demo/history",
    "/api/bots/demo/positions",
    "/api/bots/demo/pending-batches",
    "/api/bots/demo/scalping-feed",
    "/api/bots/demo/scalping-preferences",
    "/api/bots/demo/control",
    "/api/bots/demo/mark",
    "/api/bots/demo/portfolio-permissions",
    "/api/bots/demo/trade",
    "/api/cron/demo-auto-worker",
    "/api/demo/sessions",
    "/api/demo/identity-sync"
  ];
  for (const path of retired) {
    assert.ok(router.includes('"' + path + '": retiredDemoPaper'), path + " must return the explicit retirement response");
  }
  assert.match(router, /WEBSITE_DEMO_PAPER_RETIRED/);
  assert.match(router, /BROKER_CONNECTED_DEMO_ONLY/);
  assert.ok(router.includes('"/api/mt5/pairing": h36'));
});

test("Deriv account connection endpoints remain registered independently of retired paper trading", async () => {
  const router = await read("api/router.js");
  for (const route of [
    '"/api/deriv/callback": h20',
    '"/api/deriv/select-account": h23',
    '"/api/deriv/status": h25'
  ]) assert.ok(router.includes(route), "missing active broker connection route " + route);
});

test("broker-connected DEMO page exposes only disabled automated controls and keeps REAL locked", async () => {
  const page = await read("demo.html");
  assert.match(page, /id="startBot" disabled/);
  assert.match(page, /id="stopBot"[^>]*disabled/);
  assert.match(page, /Start Bot/);
  assert.match(page, /Stop Bot/);
  assert.match(page, /Maximum 15 concurrent positions/);
  assert.match(page, /Real-money order execution remains locked/);
  assert.doesNotMatch(page, /Virtual balance|paper positions|simulated positions/i);
  const sandbox = await read("demo-sandbox.html");
  assert.match(sandbox, /window\.location\.replace\("\/demo\.html"\)/);
});

test("retired website-paper preference handler returns 410 without database access", async () => {
  const source = await read("handlers/bots/demo/scalping-preferences.js");
  assert.match(source, /status\(410\)/);
  assert.match(source, /WEBSITE_DEMO_PAPER_RETIRED/);
  assert.doesNotMatch(source, /createIsolatedDemoClient/);
  assert.equal(source.includes("demoDb.from("), false);
});
