import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const website = read("../lib/mt5-demo-scalping-strategy.js");
const sharedEngine = read("../lib/scalping-engine.js");
const standaloneDecision = read("../handlers/bot-license/scalping-decision.js");
const standaloneEA = read("../mt5/Experts/TigerSchemeAI.mq5");
const policy = read("../lib/scalping-policy.js");

test("website and standalone call the same canonical scalping engine with strict sweep continuation", () => {
  assert.ok(website.includes('import { analyseScalping } from "./scalping-engine.js"'));
  assert.ok(standaloneDecision.includes('import { analyseScalping } from "../../lib/scalping-engine.js"'));
  assert.ok(website.includes("requireLiquiditySweepContinuation: MT5_DEMO_SCALPING_POLICY.requireLiquiditySweepContinuation"));
  assert.ok(standaloneDecision.includes("requireLiquiditySweepContinuation: MT5_DEMO_SCALPING_POLICY.requireLiquiditySweepContinuation"));
  assert.ok(policy.includes('SCALPING_STRATEGY_VERSION = "SHARED_SCALPING_ENGINE_V1"'));
  assert.ok(standaloneDecision.includes("strategyVersion: SCALPING_STRATEGY_VERSION"));
  assert.ok(standaloneEA.includes("SHARED_SCALPING_ENGINE_V1"));
  assert.ok(standaloneEA.includes("GetSharedScalpingDecision(tick"));
  assert.ok(!standaloneEA.includes("HasSweepContinuation"));
  assert.ok(sharedEngine.includes("export function analyseScalping"));
});

test("website and standalone retain identical DEMO risk and exposure defaults", () => {
  assert.ok(policy.includes("maxBotExposures: 15"));
  assert.ok(policy.includes("maxSpreadPoints: 8"));
  assert.ok(policy.includes("riskPerEntryPct: 0.5"));
  assert.ok(policy.includes("maxTotalOpenRiskPct: 2.0"));
  assert.ok(policy.includes("dailyLossLimitPct: 2"));
  assert.ok(policy.includes("portfolioActivationUsd: 20"));
  assert.ok(policy.includes("portfolioGivebackPct: 20"));
  assert.ok(website.includes("const MAX_BOT_EXPOSURES = MT5_DEMO_SCALPING_POLICY.maxBotExposures"));
  assert.ok(website.includes("portfolio.equity * MT5_DEMO_SCALPING_POLICY.riskPerEntryPct / 100"));
  assert.ok(website.includes("portfolio.equity * MT5_DEMO_SCALPING_POLICY.maxTotalOpenRiskPct / 100"));
  assert.ok(website.includes("dailyLossLimitPct: MT5_DEMO_SCALPING_POLICY.dailyLossLimitPct"));
  assert.ok(website.includes("portfolioActivationUsd: MT5_DEMO_SCALPING_POLICY.portfolioActivationUsd"));
  assert.ok(website.includes("portfolioGivebackPct: MT5_DEMO_SCALPING_POLICY.portfolioGivebackPct"));

  assert.ok(standaloneEA.includes("InpRiskPercent = 0.50"));
  assert.ok(standaloneEA.includes("InpMaxTotalOpenRiskPercent = 2.0"));
  assert.ok(standaloneEA.includes("InpDailyLossLimitPercent = 2.0"));
  assert.ok(standaloneEA.includes("InpMaxConcurrentPositions = 15"));
  assert.ok(standaloneEA.includes("InpMaxSpreadPoints = 8"));
  assert.ok(standaloneEA.includes("g_peakFloatingUsd>=20.0"));
  assert.ok(standaloneEA.includes("g_peakFloatingUsd*0.80"));
});
