import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../demo-sandbox.html", import.meta.url), "utf8");

test("offline practice sandbox remains available as a separate virtual practice tool", () => {
  assert.match(html, /Offline DEMO Sandbox/);
  assert.match(html, /SAFE TEST MODE — SIMULATED ONLY/);
  assert.match(html, /does not sign you in, contact Supabase, connect Deriv or MT5/);
  assert.match(html, /id="balance"/);
  assert.match(html, /id="equity"/);
  assert.match(html, /Open virtual position/);
  assert.match(html, /Activate emergency stop/);
  assert.doesNotMatch(html, /window\\.location\\.replace\\("\\/demo\\.html"\\)/);
});
