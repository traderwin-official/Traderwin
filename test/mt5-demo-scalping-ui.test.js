import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("MT5 DEMO scalping UI exposes only Start Bot and Stop Bot controls", async () => {
  const html = await readFile("demo.html", "utf8");
  const start = html.indexOf('<section class="card" id="scalping">');
  const end = html.indexOf('<section class="card">', start + 20);
  assert.ok(start >= 0 && end > start, "scalping panel must exist");
  const panel = html.slice(start, end);
  assert.match(panel, /id="startBot"/);
  assert.match(panel, /id="stopBot"/);
  assert.doesNotMatch(panel, /<input\b/i);
  assert.doesNotMatch(panel, /<select\b|<textarea\b|strategy selector|lot size per trade/i);
  assert.match(panel, /broker-aware lot sizing/i);
  assert.match(panel, /protective stop-loss/i);
  assert.match(panel, /final take-profit/i);
});

test("MT5 DEMO scalping controls stay disabled until the broker lifecycle is verified", async () => {
  const html = await readFile("demo.html", "utf8");
  const panel = html.slice(html.indexOf('<section class="card" id="scalping">'));
  assert.match(panel, /id="startBot" disabled/);
  assert.match(panel, /id="stopBot" class="secondary" disabled/);
  assert.match(panel, /complete broker order lifecycle passes its safety checks/i);
  assert.match(panel, /No paper-trading fallback is used/i);
});


test("MT5 scalping risk cap is explicit and manual lot/risk controls are absent", async () => {
  const html = await readFile("demo.html", "utf8");
  const panel = html.slice(html.indexOf('<section class="card" id="scalping">'));
  assert.match(html, /fixed 0\.25% maximum risk budget per trade/i);
  assert.doesNotMatch(html, /lot-size-control|lotSizeInput|manual risk percentage/i);
  assert.doesNotMatch(panel, /<input\b|<select\b|<textarea\b/i);
});
