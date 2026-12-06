import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";

test("Vercel API stays within the Hobby function limit using one entry point", async () => {
  const entries = await readdir(new URL("../api/", import.meta.url));
  assert.deepEqual(entries.filter(name => name.endsWith(".js")), ["router.js"]);
  assert.equal(entries.some(name => name.includes("encryption")), false);
});

test("router explicitly dispatches active handlers and retired website-paper routes", async () => {
  const source = await readFile(new URL("../api/router.js", import.meta.url), "utf8");
  const imports = [...source.matchAll(/^import (h\d+) from ["']\.\.\/handlers\/([^"']+)["'];$/gm)];
  const routeBlock = source.match(/const ROUTES = \{([\s\S]*?)\n\};/)?.[1] || "";
  const activeRoutes = [...routeBlock.matchAll(/["'](\/api\/[^"']+)["']\s*:\s*(h\d+)/g)];
  const allRoutes = [...routeBlock.matchAll(/["'](\/api\/[^"']+)["']\s*:\s*(h\d+|retiredDemoPaper)/g)];
  assert.equal(imports.length, 31, "only active API handlers are imported");
  assert.equal(activeRoutes.length, 31, "each active handler has one public route");
  assert.equal(allRoutes.length, 44, "active and retired API paths remain explicitly dispatched");
  assert.deepEqual(activeRoutes.map(match => match[2]).sort(), imports.map(match => match[1]).sort());
  assert.match(source, /const retiredDemoPaper/);
  for (const route of [
    "/api/bots/demo/pending-batches",
    "/api/bots/demo/scalping-feed",
    "/api/bots/demo/scalping-preferences",
    "/api/bots/demo/history",
    "/api/bots/demo/positions",
    "/api/cron/demo-auto-worker"
  ]) {
    assert.ok(routeBlock.includes('"' + route + '": retiredDemoPaper'), "missing retired route " + route);
  }
  assert.ok(routeBlock.includes('"/api/admin/instruments": h1'));
  assert.ok(routeBlock.includes('"/api/mt5/status": h38'));
  assert.ok(routeBlock.includes('"/api/mt5/scalping-settings": h39'));
  assert.ok(routeBlock.includes('"/api/bot-license/market-gate": h40'));
  assert.ok(routeBlock.includes('"/api/bot-license/scalping-decision": h41'));
  assert.ok(routeBlock.includes('"/api/admin/bot-license-transfer": h42'));
  assert.match(source, /req\.query\?\.__vercel_route/);
});

test("Vercel rewrite sends every API path and preserves the route suffix for dispatch", async () => {
  const config = JSON.parse(await readFile(new URL("../vercel.json", import.meta.url), "utf8"));
  assert.deepEqual(config.rewrites, [{
    source: "/api/:path*",
    destination: "/api/router?__vercel_route=:path*"
  }]);
});
