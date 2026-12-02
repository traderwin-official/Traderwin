import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

test("website DEMO paper API and cron entry points are centrally retired",async()=>{
 const source=await readFile(new URL("../api/router.js",import.meta.url),"utf8");
 const routes=[
  "/api/bots/demo/trade",
  "/api/bots/demo/close",
  "/api/bots/demo/control",
  "/api/bots/demo/positions",
  "/api/bots/demo/history",
  "/api/bots/demo/pending-batches",
  "/api/bots/demo/mark",
  "/api/bots/demo/scalping-feed",
  "/api/bots/demo/scalping-preferences",
  "/api/bots/demo/portfolio-permissions",
  "/api/demo/sessions",
  "/api/demo/identity-sync",
  "/api/cron/demo-auto-worker"
 ];
 for(const route of routes) assert.ok(source.includes('"'+route+'"'),"retired route missing: "+route);
 assert.match(source,/RETIRED_DEMO_PAPER_ROUTES\.has\(pathname\)/);
 assert.match(source,/status\(410\)/);
 assert.match(source,/WEBSITE_DEMO_PAPER_RETIRED/);
 assert.match(source,/BROKER_CONNECTED_DEMO_ONLY/);
});

test("broker-connected DEMO page remains the sole visible Trade DEMO destination",async()=>{
 const index=await readFile(new URL("../index.html",import.meta.url),"utf8");
 const page=await readFile(new URL("../demo.html",import.meta.url),"utf8");
 assert.match(index,/href="\/demo\.html"/);
 assert.match(index,/#demoSimulator\{display:none!important\}/);
 assert.match(page,/Broker-connected demo terminal/);
 assert.match(page,/id="startBot" disabled/);
 assert.match(page,/id="stopBot" class="secondary" disabled/);
 assert.doesNotMatch(page,/id="demoVirtualBalance"|id="recordPaperTrade"|id="paperTradeId"|demo_paper_sessions|open_demo_paper_trade/i);
});
