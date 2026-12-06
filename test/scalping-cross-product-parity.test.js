import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const website = read("../lib/mt5-demo-scalping-strategy.js");
const sharedEngine = read("../lib/scalping-engine.js");
const standaloneDecision = read("../handlers/bot-license/scalping-decision.js");
const standaloneEA = read("../mt5/Experts/TigerSchemeAI.mq5");

test("website and standalone call the same canonical scalping engine with strict sweep continuation", () => {
  assert.ok(website.includes('import { analyseScalping } from "./scalping-engine.js"'));
  assert.ok(standaloneDecision.includes('import { analyseScalping } from "../../lib/scalping-engine.js"'));
  assert.ok(website.includes("requireLiquiditySweepContinuation: true"));
  assert.ok(standaloneDecision.includes("requireLiquiditySweepContinuation: true"));
  assert.ok(standaloneEA.includes("SHARED_SCALPING_ENGINE_V1"));
  assert.ok(standaloneEA.includes("GetSharedScalpingDecision(tick"));
  assert.ok(!standaloneEA.includes("HasSweepContinuation"));
  assert.ok(sharedEngine.includes("export function analyseScalping"));
});

test("website and standalone retain identical DEMO risk and exposure defaults", () => {
  assert.ok(website.includes("const MAX_BOT_EXPOSURES = 15"));
  assert.ok(website.includes("portfolio.equity * 0.25 / 100"));
  assert.ok(website.includes("portfolio.equity * 0.02"));
  assert.ok(website.includes("dailyLossLimitPct: 20"));
  assert.ok(website.includes("portfolioActivationUsd: 20"));
  assert.ok(website.includes("portfolioGivebackPct: 20"));

  assert.ok(standaloneEA.includes("InpRiskPercent = 0.25"));
  assert.ok(standaloneEA.includes("InpMaxTotalOpenRiskPercent = 2.0"));
  assert.ok(standaloneEA.includes("InpDailyLossLimitPercent = 20.0"));
  assert.ok(standaloneEA.includes("InpMaxConcurrentPositions = 15"));
  assert.ok(standaloneEA.includes("g_peakFloatingUsd>=20.0"));
  assert.ok(standaloneEA.includes("g_peakFloatingUsd*0.80"));
});
