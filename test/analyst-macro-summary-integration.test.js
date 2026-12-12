import test from "node:test";
import assert from "node:assert/strict";
import { buildAnalystResearchSummary } from "../lib/analyst-research-summary.js";

test("research summary exposes combined macro context while keeping it non-directional",()=>{
 const summary=buildAnalystResearchSummary({
  instrument:"XAUUSD",
  officialMacro:{status:"AVAILABLE",observations:[{name:"CPI",category:"INFLATION",value:325,unit:"index",observationPeriod:"2026-M11"}]},
  beaMacro:{status:"AVAILABLE",observations:[{name:"PCE",category:"PCE_MONTHLY_CHANGE",value:0.2,unit:"percent",observationPeriod:"2026-M11"}]},
  treasuryYields:{status:"AVAILABLE",observationDate:"2026-12-10",observations:[{nominal10YearPercent:4.1,real10YearPercent:1.8}],real10YearDailyChange:-0.04},
  cftcCot:{status:"AVAILABLE",reportDate:"2026-12-08",observations:[{managedMoneyNet:40000}],weeklyNetChange:-1200},
  newsContext:{articles:[{macroTopic:"MONETARY_POLICY"}]}
 });
 assert.equal(summary.fundamental.macroContext.schema,"YT_ANALYST_MACRO_CONTEXT_V1");
 assert.equal(summary.fundamental.macroContext.goldOpportunityCost.realMovement,"DOWN");
 assert.equal(summary.fundamental.macroContext.overallDirectionalBias,"NOT_CALCULATED");
 assert.equal(summary.execution.authorized,false);
});
