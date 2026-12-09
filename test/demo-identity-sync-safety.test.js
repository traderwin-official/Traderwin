import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("account-mode changes use the server identity-sync route and never enable REAL trading", async () => {
  const handler = await readFile(new URL("../handlers/demo/identity-sync.js", import.meta.url), "utf8");
  const onboarding = await readFile(new URL("../onboarding.html", import.meta.url), "utf8");
  const router = await readFile(new URL("../api/router.js", import.meta.url), "utf8");
  assert.match(handler, /real_trading_enabled: false/);
  assert.match(handler, /realTradingEnabled: false/);
  assert.match(handler, /entries_blocked: true/);
  assert.match(onboarding, /fetch\("\/api\/demo\/identity-sync"/);
  assert.match(onboarding, /Authorization/);
  assert.match(router, /"\/api\/demo\/identity-sync": h49/);
  assert.doesNotMatch(onboarding, /from\("trader_profiles"\)\.upsert|from\("trader_profiles"\)\.insert/);
});

test("Trade DEMO opens a focused workspace with only Start Bot and Stop Bot visible", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /href="#demoSimulator"/);
  assert.match(html, /href="#demoScalpingPanel"/);
  assert.match(html, /body\.demo-focus-mode/);
  assert.match(html, /id="startScalpingBot" disabled/);
  assert.match(html, /id="stopScalpingBot" disabled/);
  assert.match(html, /hidden aria-hidden="true"/);
  assert.match(html, /window\.addEventListener\("hashchange",syncDemoFocus\)/);
  const visibleControls = html.match(/<div class="scalping-bot-actions">([\s\S]*?)<\/div>/)?.[1] || "";
  assert.equal((visibleControls.match(/<button/g) || []).length, 2);
  assert.match(html, /Website DEMO paper execution only/);
  assert.match(html, /maximum 15 concurrent positions/);
  assert.match(html, /REAL order execution remains locked/);
});
