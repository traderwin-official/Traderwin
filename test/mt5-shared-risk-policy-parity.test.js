import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MT5_DEMO_SCALPING_POLICY } from "../lib/scalping-policy.js";

test("website and standalone DEMO scalping share one conservative risk policy", async () => {
  assert.deepEqual({
    riskPerEntryPct: MT5_DEMO_SCALPING_POLICY.riskPerEntryPct,
    maxTotalOpenRiskPct: MT5_DEMO_SCALPING_POLICY.maxTotalOpenRiskPct,
    dailyLossLimitPct: MT5_DEMO_SCALPING_POLICY.dailyLossLimitPct,
    maxBotExposures: MT5_DEMO_SCALPING_POLICY.maxBotExposures,
    maxSpreadPoints: MT5_DEMO_SCALPING_POLICY.maxSpreadPoints
  }, {
    riskPerEntryPct: 0.5,
    maxTotalOpenRiskPct: 2,
    dailyLossLimitPct: 2,
    maxBotExposures: 15,
    maxSpreadPoints: 8
  });

  const ea = await readFile(new URL("../mt5/Experts/TigerSchemeAI.mq5", import.meta.url), "utf8");
  assert.match(ea, /InpRiskPercent\s*=\s*0\.50/);
  assert.match(ea, /InpMaxTotalOpenRiskPercent\s*=\s*2\.0/);
  assert.match(ea, /InpDailyLossLimitPercent\s*=\s*2\.0/);
  assert.match(ea, /InpMaxConcurrentPositions\s*=\s*15/);
  assert.match(ea, /InpMaxSpreadPoints\s*=\s*8/);

  const cycle = await readFile(new URL("../lib/mt5-demo-entry-cycle.js", import.meta.url), "utf8");
  assert.match(cycle, /MT5_DEMO_SCALPING_POLICY/);
  assert.match(cycle, /riskPercent:\s*MT5_DEMO_SCALPING_POLICY\.riskPerEntryPct/);
  assert.match(cycle, /dailyLossLimitPercent:\s*MT5_DEMO_SCALPING_POLICY\.dailyLossLimitPct/);
});
