import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

test("website paper DEMO routes are retired centrally with an explicit 410 response",async()=>{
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
 for(const route of routes) assert.ok(source.includes('"'+route+'": retiredDemoPaper'),"retired route missing: "+route);
 assert.match(source,/WEBSITE_DEMO_PAPER_RETIRED/);
 assert.match(source,/BROKER_CONNECTED_DEMO_ONLY/);
 assert.match(source,/status\(410\)/);
});

test("MT5 pairing route remains available while legacy paper routes are retired",async()=>{
 const source=await readFile(new URL("../api/router.js",import.meta.url),"utf8");
 assert.match(source,/"\/api\/mt5\/pairing": h36/);
 assert.match(source,/"\/api\/bots\/demo\/trade": retiredDemoPaper/);
});
