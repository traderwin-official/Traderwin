import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const ea = await readFile(new URL("../mt5/Experts/TigerSchemeAI.mq5", import.meta.url), "utf8");
const gate = await readFile(new URL("../handlers/mt5/market-intelligence-gate.js", import.meta.url), "utf8");
const router = await readFile(new URL("../api/router.js", import.meta.url), "utf8");

test("Tiger Scheme is a separate, license-bound MT5 DEMO Expert Advisor", () => {
  assert.match(ea, /#property description "Tiger Scheme AI Bot standalone MT5 Expert Advisor/);
  assert.match(ea, /VerifyLicense\("ACTIVATE"\)/);
  assert.match(ea, /VerifyLicense\("VERIFY"\)/);
  assert.match(ea, /ACCOUNT_TRADE_MODE_DEMO/);
  assert.match(ea, /ACCOUNT_MARGIN_MODE_RETAIL_HEDGING/);
  assert.match(ea, /REAL and contest accounts are blocked/);
  assert.match(ea, /MT5_/);
  assert.match(ea, /accountBound/);
  assert.match(ea, /IsBoundDemoAccountCurrent\(\)/);
  assert.match(ea, /ACCOUNT_IDENTITY_CHANGED_BLOCKED/);
});

test("Tiger Scheme uses multi-timeframe sweep continuation and bounded risk", () => {
  for (const token of ["PERIOD_M1", "PERIOD_M5", "PERIOD_M15", "PERIOD_H1", "PERIOD_H4",
    "HasSweepContinuation", "InpRiskPercent>0.25", "InpMaxConcurrentPositions>15",
    "InpDailyLossLimitPercent>20", "OrderCalcProfit", "OrderCalcMargin", "GlobalVariableSetOnCondition", "GlobalVariableTemp", "AcquireEntryLock", "GlobalVariableSet(signalKey"]) {
    assert.ok(ea.includes(token), "missing required safety/strategy token: " + token);
  }
  assert.match(ea, /SendBotMarketOrder\(/);
  assert.match(ea, /TRADE_ACTION_DEAL/);
  assert.match(ea, /OrderSend\(request,result\)/);
  assert.doesNotMatch(ea, /#include <Trade\/Trade\.mqh>|CTrade/);
  assert.match(ea, /DEAL_COMMISSION/);
  assert.match(ea, /PORTFOLIO_PROFIT_GIVEBACK_GUARD/);
});

test("Tiger Scheme has no martingale, grid, or partial-exit implementation", () => {
  assert.doesNotMatch(ea, /martingale|grid trading|partial close|PositionClosePartial/i);
  assert.match(ea, /g_peakFloatingUsd\*0\.80/);
  assert.match(ea, /entry\+favourable\*0\.70/);
  assert.match(ea, /entry-favourable\*0\.70/);
});

test("Tiger Scheme requires broker-deal and live-position evidence before accepting an entry", () => {
  assert.match(ea, /VerifyEntryExecutionEvidence/);
  assert.match(ea, /DEAL_ORDER/);
  assert.match(ea, /DEAL_MAGIC/);
  assert.match(ea, /DEAL_POSITION_ID/);
  assert.match(ea, /BROKER_PARTIAL_FILL_RECONCILIATION_REQUIRED/);
  assert.match(ea, /BROKER_FILL_EVIDENCE_UNRESOLVED/);
  assert.match(ea, /MathAbs\(filledVolume-requestedVolume\)>step\*0\.5/);
  assert.match(ea, /POSITION_IDENTIFIER/);
  assert.doesNotMatch(ea, /return result\.retcode==TRADE_RETCODE_DONE \|\|\s*result\.retcode==TRADE_RETCODE_DONE_PARTIAL/);
});

test("Tiger Scheme selects only a broker-supported MT5 filling policy", () => {
  assert.match(ea, /ResolveSymbolFillingMode/);
  assert.match(ea, /SYMBOL_TRADE_EXEMODE/);
  assert.match(ea, /SYMBOL_TRADE_EXECUTION_MARKET/);
  assert.match(ea, /if\(!ResolveSymbolFillingMode/);
  assert.match(ea, /RETURN is not valid for Market Execution/);
});

test("Tiger Scheme requires exact broker close-deal evidence before confirming a close", () => {
  assert.match(ea, /positionId=\(ulong\)PositionGetInteger\(POSITION_IDENTIFIER\)/);
  assert.match(ea, /HistoryDealSelect\(result\.deal\)/);
  assert.match(ea, /DEAL_ENTRY_OUT/);
  assert.match(ea, /DEAL_POSITION_ID/);
  assert.match(ea, /MathAbs\(closedVolume-volume\)>step\*0\.5/);
  assert.match(ea, /return !PositionSelectByTicket\(ticket\)/);
});

test("Tiger Scheme requires the authenticated server-side news/calendar gate before every new entry", () => {
  assert.match(ea, /InpMarketGateApiUrl/);
  assert.match(ea, /VerifyMarketIntelligenceGate\(\)/);
  assert.match(ea, /if\(!VerifyMarketIntelligenceGate\(\)\) return/);
  assert.match(ea, /YT_MARKET_GATE_V1/);
  assert.match(ea, /MARKET_INTELLIGENCE_BLOCKED_OR_UNKNOWN/);
  assert.match(gate, /isLicenseBoundToMt5Account/);
  assert.match(gate, /getGdeltNewsRiskStatus/);
  assert.match(gate, /getBiQuoteCalendarRiskStatus/);
  assert.match(gate, /statuses\.every\(value=>value===\"CLEAR\"\)/);
  assert.match(gate, /newsFresh/);
  assert.match(gate, /calendarFresh/);
  assert.match(gate, /executionAuthorized:false/);
  assert.match(router, /\/api\/mt5\/market-intelligence-gate/);
});

test("Tiger Scheme requires a fresh license-bound market intelligence ALLOW before every entry", () => {
  assert.match(ea, /InpMarketGateApiUrl/);
  assert.match(ea, /VerifyMarketIntelligenceGate\(tick\)/);
  assert.match(ea, /MARKET_INTELLIGENCE_BLOCKED/);
  assert.match(ea, /expiresAtUnix/);
  assert.match(ea, /expiresAt>now\+60/);
  assert.match(ea, /executionAuthorized/);
  assert.match(ea, /accountMode.*DEMO/);
});

test("Tiger Scheme rejects stale market-gate responses and requires both source statuses", () => {
  assert.match(ea, /HasFreshGateTimestamp/);
  assert.match(ea, /age>=-5 && age<=120/);
  assert.match(ea, /MARKET_INTELLIGENCE_BLOCKED_OR_UNKNOWN/);
  assert.match(gate, /statuses\.every\(value=>value===\"CLEAR\"\)/);
  assert.match(gate, /newsFresh/);
  assert.match(gate, /calendarFresh/);
  assert.match(gate, /now-newsAt>=0&&now-newsAt<=20\*60\*1000/);
  assert.match(gate, /now-calendarAt>=0&&now-calendarAt<=2\*60\*1000/);
});
