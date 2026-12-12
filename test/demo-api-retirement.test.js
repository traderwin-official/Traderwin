import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

test("website paper DEMO API routes remain active alongside the broker-connected MT5 routes",async()=>{
 const source=await readFile(new URL("../api/router.js",import.meta.url),"utf8");
 for(const route of [
  '"/api/bots/demo/trade": h11',
  '"/api/bots/demo/close": h7',
  '"/api/bots/demo/control": h8',
  '"/api/bots/demo/positions": h32',
  '"/api/bots/demo/history": h31',
  '"/api/bots/demo/pending-batches": h33',
  '"/api/bots/demo/mark": h9',
  '"/api/bots/demo/scalping-feed": h34',
  '"/api/bots/demo/scalping-preferences": h35',
  '"/api/bots/demo/portfolio-permissions": h10',
  '"/api/demo/sessions": h16',
  '"/api/cron/demo-auto-worker": h15'
 ]) assert.ok(source.includes(route),"active route missing: "+route);
 assert.doesNotMatch(source,/retiredDemoPaper|WEBSITE_DEMO_PAPER_RETIRED/);
});

test("MT5 pairing and controls remain independently registered",async()=>{
 const source=await readFile(new URL("../api/router.js",import.meta.url),"utf8");
 for(const route of [
  '"/api/mt5/pairing": h36',
  '"/api/mt5/control": h37',
  '"/api/mt5/status": h38',
  '"/api/mt5/scalping-settings": h39'
 ]) assert.ok(source.includes(route),"MT5 route missing: "+route);
});
