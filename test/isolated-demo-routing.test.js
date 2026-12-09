import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL("../" + path, import.meta.url), "utf8");

test("website paper DEMO APIs remain registered and broker routes are added independently", async () => {
  const router = await read("api/router.js");
  const active = [
    '"/api/bots/demo/close": h7',
    '"/api/bots/demo/history": h31',
    '"/api/bots/demo/positions": h32',
    '"/api/bots/demo/pending-batches": h33',
    '"/api/bots/demo/scalping-feed": h34',
    '"/api/bots/demo/scalping-preferences": h35',
    '"/api/bots/demo/control": h8',
    '"/api/bots/demo/mark": h9',
    '"/api/bots/demo/portfolio-permissions": h10',
    '"/api/bots/demo/trade": h11',
    '"/api/cron/demo-auto-worker": h15',
    '"/api/demo/sessions": h16'
  ];
  for (const route of active) assert.ok(router.includes(route), "missing website DEMO route " + route);
  for (const route of [
    '"/api/mt5/pairing": h36',
    '"/api/mt5/control": h37',
    '"/api/mt5/status": h38',
    '"/api/mt5/scalping-settings": h39'
  ]) assert.ok(router.includes(route), "missing broker DEMO route " + route);
  assert.doesNotMatch(router, /WEBSITE_DEMO_PAPER_RETIRED|retiredDemoPaper/);
});

test("Deriv account connection endpoints remain registered independently of website and MT5 DEMO", async () => {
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
  assert.doesNotMatch(page, /demoVirtualBalance|virtualBalance|paperPositions/);
});

test("website paper scalping preference handler remains active rather than retired", async () => {
  const source = await read("handlers/bots/demo/scalping-preferences.js");
  assert.match(source, /STATUS/);
  assert.match(source, /ENABLE_PAPER_EXECUTION/);
  assert.doesNotMatch(source, /status\(410\)|WEBSITE_DEMO_PAPER_RETIRED/);
});
