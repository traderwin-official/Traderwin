import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("verified prop-firm preflight remains policy-only and no REAL order executor is present", async () => {
  const source = await readFile(new URL("../lib/verified-prop-firm-order-preflight.js", import.meta.url), "utf8");
  assert.match(source, /preflightPropFirmOrder/);
  assert.doesNotMatch(source, /placeRealOrder|submitOrder|sendOrder|createOrder/);
  await assert.rejects(
    () => readFile(new URL("../lib/verified-prop-firm-order-execution.js", import.meta.url), "utf8"),
    error => error?.code === "ENOENT"
  );
});
