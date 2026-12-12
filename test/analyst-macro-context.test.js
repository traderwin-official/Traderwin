import test from "node:test";
import assert from "node:assert/strict";
import { buildAnalystMacroContext } from "../lib/analyst-macro-context.js";

test("combines real-yield, inflation and CFTC context without inventing a gold direction",()=>{
 const result=buildAnalystMacroContext({
  treasuryYields:{status:"AVAILABLE",observationDate:"2026-12-10",observations:[{nominal10YearPercent:4.1,real10YearPercent:1.8}],nominal10YearDailyChange:0.03,real10YearDailyChange:-0.04},
  officialMacro:{status:"AVAILABLE",observations:[{name:"CPI",category:"INFLATION",value:325,unit:"index",observationPeriod:"2026-M11"}]},
  beaMacro:{status:"AVAILABLE",observations:[{name:"PCE",category:"PCE_MONTHLY_CHANGE",value:0.2,unit:"percent",observationPeriod:"2026-M11"}]},
  cftcCot:{status:"AVAILABLE",reportDate:"2026-12-08",observations:[{managedMoneyNet:40000}],weeklyNetChange:-1200},
  headlines:[{macroTopic:"MONETARY_POLICY"},{macroTopic:"INFLATION"}]
 });
 assert.equal(result.goldOpportunityCost.realMovement,"DOWN");
 assert.equal(result.inflationAndActivity.observations.length,2);
 assert.equal(result.positioning.positioningChange,"NET_LONG_DECREASE");
 assert.equal(result.newsTopicCounts.MONETARY_POLICY,1);
 assert.equal(result.overallDirectionalBias,"NOT_CALCULATED");
 assert.equal(result.executionAuthorized,false);
 assert.ok(result.missingLiveFactors.includes("COMPLETE_LICENSED_ECONOMIC_CALENDAR"));
});

test("missing and malformed sources remain unavailable and never become zero or CLEAR",()=>{
 const result=buildAnalystMacroContext({});
 assert.equal(result.goldOpportunityCost.real10YearPercent,null);
 assert.equal(result.goldOpportunityCost.realMovement,"UNAVAILABLE");
 assert.equal(result.positioning.managedMoneyNet,null);
 assert.equal(result.inflationAndActivity.observations.length,0);
 assert.equal(result.overallDirectionalBias,"NOT_CALCULATED");
 assert.equal(result.executionAuthorized,false);
});
