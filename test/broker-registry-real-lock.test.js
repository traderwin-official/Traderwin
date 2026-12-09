import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("MT4 and MT5 adapter registries cannot enable REAL read or close from environment flags", async () => {
  const mt4 = await readFile(new URL("../lib/mt4-bridge-registry.js", import.meta.url), "utf8");
  const mt5 = await readFile(new URL("../lib/mt5-bridge-registry.js", import.meta.url), "utf8");
  assert.match(mt4, /allowRealRead: false/);
  assert.match(mt4, /allowRealClose: false/);
  assert.match(mt5, /allowRealRead: false/);
  assert.match(mt5, /allowRealClose: false/);
  assert.doesNotMatch(mt4, /REAL_READ_ENABLED/);
  assert.doesNotMatch(mt4, /REAL_CLOSE_ENABLED/);
  assert.doesNotMatch(mt5, /REAL_READ_ENABLED/);
  assert.doesNotMatch(mt5, /REAL_CLOSE_ENABLED/);
});

test("generic API/FIX gateway registry hard-locks every REAL capability", async () => {
  const source = await readFile(new URL("../lib/forex-broker-registry.js", import.meta.url), "utf8");
  assert.match(source, /allowRealRead: false/);
  assert.match(source, /allowRealClose: false/);
  assert.match(source, /allowRealOpen: false/);
});
