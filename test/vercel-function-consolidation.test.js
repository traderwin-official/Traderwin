import test from "node:test";
import assert from "node:assert/strict";
import { access, readdir, readFile } from "node:fs/promises";

test("Vercel API stays within the Hobby function limit using one entry point", async () => {
  const entries = await readdir(new URL("../api/", import.meta.url));
  assert.deepEqual(entries.filter(name => name.endsWith(".js")), ["router.js"]);
  assert.equal(entries.some(name => name.includes("encryption")), false);
});

test("router registers every legacy and scalping API route", async () => {
  const source = await readFile(new URL("../api/router.js", import.meta.url), "utf8");
    for (const match of source.matchAll(/(?:import|export)\s+(?:[^"']*?\s+from\s+)?["'](\.{1,2}\/[^"']+)["']/g)) {
  const routeBlock = source.match(/const ROUTES = \{([\s\S]*?)\n\};/)?.[1] || "";
  const routes = [...routeBlock.matchAll(/["'](\/api\/[^"']+)["']\s*:\s*(h\d+)/g)];
  assert.equal(imports.length, 37, "all API handlers must be imported once");
  assert.equal(routes.length, 37, "all API handlers must have one public route");
  assert.deepEqual(routes.map(match => match[2]).sort(), imports.map(match => match[1]).sort());
  const handlerFiles = (await readdir(new URL("../handlers/", import.meta.url), {recursive:true}))
    .filter(path => path.endsWith(".js")).map(path => "handlers/" + path).sort();
  assert.deepEqual(imports.map(match => "handlers/" + match[2]).sort(), handlerFiles, "every handler file must be reachable through the router");
  assert.match(source, /req\.query\?\.__vercel_route/);
  for (const route of [
    "/api/bots/demo/pending-batches",
    "/api/bots/demo/scalping-feed",
    "/api/bots/demo/scalping-preferences",
    "/api/admin/instruments",
    "/api/cron/demo-auto-worker",
    "/api/demo/identity-sync"
  ]) assert.ok(routes.some(match => match[1] === route), "missing route " + route);
});

test("Vercel rewrite sends every API path and preserves the route suffix for dispatch", async () => {
  const config = JSON.parse(await readFile(new URL("../vercel.json", import.meta.url), "utf8"));
  assert.deepEqual(config.rewrites, [{
    source: "/api/:path*",
    destination: "/api/router?__vercel_route=:path*"
  }]);
});


test("every relative import in deployed handler files resolves from its own directory", async () => {
  const handlerRoot = new URL("../handlers/", import.meta.url);
  const files = (await readdir(handlerRoot, { recursive: true }))
    .filter(path => path.endsWith(".js"));
  const missing = [];
  for (const file of files) {
    const fileUrl = new URL(file, handlerRoot);
    const source = await readFile(fileUrl, "utf8");
    for (const match of source.matchAll(/(?:import|export)\\s+(?:[^"']*?\\s+from\\s+)?["'](\\.{1,2}\\/[^"']+)["']/g)) {
      const specifier = match[1];
      try {
        await access(new URL(specifier, fileUrl));
      } catch {
        missing.push(file + " -> " + specifier);
      }
    }
  }
  assert.deepEqual(missing, [], "all handler-relative imports must resolve before Vercel starts the shared API router");
});
