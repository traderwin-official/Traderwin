import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const ea = await readFile(new URL("../mt5/Experts/TigerSchemeAI.mq5", import.meta.url), "utf8");
const gate = await readFile(new URL("../handlers/bot-license/market-gate.js", import.meta.url), "utf8");
const decision = await readFile(new URL("../handlers/bot-license/scalping-decision.js", import.meta.url), "utf8");
const sharedGate = await readFile(new URL("../lib/mt5-market-risk-gate.js", import.meta.url), "utf8");
const router = await readFile(new URL("../api/router.js", import.meta.url), "utf8");
const confluence = await readFile(new URL("../lib/market-intelligence.js", import.meta.url), "utf8");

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
    "GetSharedScalpingDecision", "BuildCandleArrayJson", "InpRiskPercent>0.50", "InpMaxConcurrentPositions>15",
    "InpDailyLossLimitPercent>2.0", "OrderCalcProfit", "OrderCalcMargin", "GlobalVariableSetOnCondition", "GlobalVariableTemp", "AcquireEntryLock", "GlobalVariableSet(signalKey"]) {
    assert.ok(ea.includes(token), "missing required safety/strategy token: " + token);
  }
  assert.match(ea, /SendBotMarketOrder\(/);
  assert.match(ea, /TRADE_ACTION_DEAL/);
  assert.match(ea, /OrderSend\(request,result\)/);
  assert.doesNotMatch(ea, /#include <Trade\/Trade\.mqh>|CTrade/);
  assert.match(ea, /DEAL_COMMISSION/);
  assert.match(ea, /PORTFOLIO_PROFIT_GIVEBACK_GUARD/);
  assert.match(ea, /InpMaxTotalOpenRiskPercent/);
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

test("Tiger Scheme normalizes entry and protective prices to broker tick size", () => {
  assert.match(ea, /NormalizeBrokerPrice\(const string symbol,const double price\)/);
  assert.match(ea, /SYMBOL_TRADE_TICK_SIZE/);
  assert.match(ea, /sl=NormalizeBrokerPrice\(_Symbol,sl\)/);
  assert.match(ea, /tp=NormalizeBrokerPrice\(_Symbol,tp\)/);
  assert.match(ea, /candidate=NormalizeBrokerPrice\(symbol,candidate\)/);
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
  assert.match(ea, /HistorySelect\(serverNow-180,serverNow\+5\)/);
  assert.match(ea, /DEAL_ORDER/);
  assert.match(ea, /closedVolume\+=dealVolume/);
  assert.match(ea, /DEAL_ENTRY_OUT/);
  assert.match(ea, /DEAL_POSITION_ID/);
  assert.match(ea, /MathAbs\(closedVolume-volume\)>step\*0\.5/);
  assert.match(ea, /return !PositionSelectByTicket\(ticket\)/);
});


test("Tiger Scheme requires a fresh shared-strategy decision and license-bound market-risk ALLOW before every entry", () => {
  assert.match(ea, /InpScalpingDecisionApiUrl/);
  assert.doesNotMatch(ea, /InpMarketGateApiUrl|VerifyMarketIntelligenceGate/);
  assert.ok(ea.includes("GetSharedScalpingDecision(tick"));
  assert.match(ea, /SHARED_SCALPING_ENGINE_V1/);
  for (const key of ["maxBotExposures","riskPerEntryPct","maxTotalOpenRiskPct","dailyLossLimitPct","portfolioActivationUsd","portfolioGivebackPct"]) assert.ok(ea.includes(`"${key}"`));
  assert.ok(ea.includes("SHARED_RISK_POLICY_MISMATCH"));
  assert.match(ea, /expiresAtUnix/);
  assert.ok(ea.includes('ExtractJsonInteger(payload,"marketGateExpiresAtUnix",marketGateExpiry)'));
  assert.match(ea, /executionAuthorized/);
  assert.match(ea, /accountMode.*DEMO/);
  assert.match(ea, /IsDecisionCheckDue/);
  assert.doesNotMatch(ea, /HasSweepContinuation|InpFastEmaPeriod|InpRewardRisk/);
  assert.match(decision, /evaluateMt5MarketRiskGate/);
  assert.match(decision, /gate\?\.decision !== "ALLOW"/);
  assert.match(decision, /marketGateExpiresAtUnix/);
  assert.match(gate, /createStandaloneMarketGateHandler/);
  assert.match(gate, /isLicenseBoundToMt5Account/);
  assert.match(gate, /MT5_GOLD_LIFETIME/);
  assert.match(gate, /MT5_GOLD_MONTHLY/);
  assert.match(gate, /getGdeltNewsRiskStatus/);
  assert.match(gate, /getBiQuoteCalendarRiskStatus/);
  assert.match(gate, /getXausGoldReference/);
  assert.match(sharedGate, /evaluateMarketConfluence/);
  assert.match(sharedGate, /getIndependentEvidence = loadConfiguredIndependentEvidenceBundle/);
  assert.match(sharedGate, /attestMarketEvidence/);
  assert.match(confluence, /minimumIndependentSources = 3/);
  assert.ok(sharedGate.includes("newsRisk?.status === \"CLEAR\""));
  assert.ok(sharedGate.includes("calendarRisk?.status === \"CLEAR\""));
  assert.match(sharedGate, /executionAuthorized: false/);
  assert.ok(router.includes("\"/api/bot-license/market-gate\": h40"));
});

test("Tiger Scheme enforces the shared 2 percent portfolio open-risk ceiling", () => {
  assert.match(ea, /InpMaxTotalOpenRiskPercent = 2\.0/);
  assert.match(ea, /CurrentBotOpenRiskCash/);
  assert.match(ea, /OrderCalcProfit\(type,symbol,volume,entry,stop,pnlAtStop\)/);
  assert.match(ea, /currentRisk\+plannedRisk>totalRiskLimit/);
  assert.match(ea, /MathCeil\(MathMax\(0\.0,-pnlAtStop\)\*100\.0\)\/100\.0/);
  assert.match(ea, /MathCeil\(MathMax\(0\.0,-plannedPnl\)\*100\.0\)\/100\.0/);
  assert.match(ea, /InpMaxTotalOpenRiskPercent>2\.0/);
});

test("Tiger Scheme keeps existing DEMO position protection active when license renewal fails", () => {
  assert.match(ea, /if\(CountBotPositions\(\)>0\) ManageProfitProtection\(\)/);
  assert.match(ea, /DAILY_LOSS_GUARD_CLOSE_PENDING/);
  assert.match(ea, /bool allClosed=CloseAllBotPositions\(\)/);
  const onTick = ea.slice(ea.indexOf("void OnTick()"), ea.indexOf("void OnDeinit"));
  assert.ok(onTick.indexOf("ManageProfitProtection") < onTick.indexOf("if(!g_botStarted || !g_licenseVerified"));
});

test("Tiger Scheme throttles failed license checks instead of retrying every timer tick", () => {
  const verify = ea.slice(ea.indexOf("bool VerifyLicense"), ea.indexOf("bool ExtractJsonInteger"));
  assert.ok(verify.indexOf("g_lastLicenseCheck=TimeCurrent()") < verify.indexOf("WebRequest("));
});

test("Tiger Scheme submits a fresh broker quote timestamp to the signed shared decision gate", () => {
  assert.ok(ea.includes("quoteAgeMs=((long)serverNow-(long)tick.time)*1000"));
  assert.ok(ea.includes("quoteAgeMs\\\":"));
  assert.ok(decision.includes("Number.isFinite(quoteAgeMs)"));
  assert.ok(decision.includes("observedNow - quoteAsOfMs > 10_000"));
  assert.ok(decision.includes("quoteAsOfUnix"));
  assert.ok(decision.includes("observedNow - quoteAsOfMs > 10_000"));
  assert.ok(decision.includes("getIndependentEvidence = loadConfiguredIndependentEvidenceBundle"));
  assert.ok(sharedGate.includes("getIndependentEvidence = loadConfiguredIndependentEvidenceBundle"));
  assert.ok(gate.includes("isLicenseBoundToMt5Account"));
});

test("Tiger Scheme persists the daily loss halt across restarts until the next broker day", () => {
  assert.ok(ea.includes("g_dailyHaltKey=\"TG_DH_\""));
  assert.ok(ea.includes("GlobalVariableCheck(g_dailyHaltKey) && GlobalVariableGet(g_dailyHaltKey)>0.5"));
  assert.ok(ea.includes("GlobalVariableSet(g_dailyHaltKey,1.0)"));
  assert.ok(ea.includes("GlobalVariablesFlush()"));
  assert.doesNotMatch(ea.slice(ea.indexOf("bool RefreshDayStartBalance"), ea.indexOf("bool CheckDailyLossGuard")), /g_dailyHalt=false/);
});

test("Tiger Scheme cannot bypass portfolio guards by changing its magic or loosening execution parameters", () => {
  assert.ok(ea.includes("InpMagicNumber!=62026002"));
  assert.ok(ea.includes("InpRiskPercent>0.50"));
  assert.ok(ea.includes("InpMaxTotalOpenRiskPercent>2.0"));
  assert.ok(ea.includes("InpDailyLossLimitPercent>2.0"));
  assert.ok(ea.includes("InpMaxConcurrentPositions>15"));
  assert.ok(ea.includes("InpLicenseRefreshSeconds>600"));
});

test("Tiger Scheme reconciles every deal for a full close order, including broker-split fills", () => {
  const close = ea.slice(ea.indexOf("bool CloseBotPosition"), ea.indexOf("bool VerifyEntryExecutionEvidence"));
  assert.ok(close.includes("HistorySelect(serverNow-180,serverNow+5)"));
  assert.ok(close.includes("DEAL_ORDER"));
  assert.ok(close.includes("DEAL_ENTRY_OUT"));
  assert.ok(close.includes("DEAL_POSITION_ID"));
  assert.ok(close.includes("closedVolume+=dealVolume"));
  assert.ok(close.includes("MathAbs(closedVolume-volume)>step*0.5"));
  assert.ok(close.includes("return !PositionSelectByTicket(ticket)"));
});

test("Tiger Scheme persists portfolio giveback liquidation and blocks new entries until flat", () => {
  assert.ok(ea.includes("g_profitLockKey=\"TG_PL_\""));
  assert.ok(ea.includes("GlobalVariableSet(g_profitLockKey,1.0)"));
  assert.ok(ea.includes("g_profitLockTriggered=GlobalVariableCheck(g_profitLockKey)"));
  assert.ok(ea.includes("if(g_profitLockTriggered)"));
  assert.ok(ea.includes("PORTFOLIO_PROFIT_GIVEBACK_GUARD_CLOSE_PENDING"));
  assert.ok(ea.includes("g_profitLockTriggered=false"));
  assert.ok(ea.includes("GlobalVariableSet(g_profitLockKey,0.0)"));
});

test("Tiger Scheme fails closed on non-USD accounts until USD guard conversion is verified", () => {
  assert.ok(ea.includes("AccountInfoString(ACCOUNT_CURRENCY)!=\"USD\""));
  assert.ok(ea.includes("requires a USD-denominated DEMO account"));
});

test("Tiger Scheme connects and verifies FXPesa DEMO before exposing explicit Start Bot and Stop Bot controls",()=>{
  assert.match(ea,/TIGER_START_BUTTON/);
  assert.match(ea,/TIGER_STOP_BUTTON/);
  assert.match(ea,/CreateBotControlButton\(TIGER_START_BUTTON,"START BOT"/);
  assert.match(ea,/CreateBotControlButton\(TIGER_STOP_BUTTON,"STOP BOT"/);
  assert.match(ea,/g_licenseVerified=VerifyLicense\("ACTIVATE"\)/);
  assert.match(ea,/g_lastStatus="CONNECTED_READY_TO_START"/);
  assert.match(ea,/g_botStarted=false/);
  assert.match(ea,/void OnChartEvent\(/);
  assert.match(ea,/if\(!g_botStarted \|\| !g_licenseVerified \|\| g_dailyHalt \|\| g_profitLockTriggered\) return/);
  assert.match(ea,/g_lastStatus="BOT_STARTED_WAITING_FOR_VALID_SIGNAL"/);
  assert.match(ea,/g_lastStatus="BOT_STOPPED_EXISTING_POSITIONS_MANAGED"/);
  assert.match(ea,/Bot: ",\(g_botStarted \? "RUNNING" : "STOPPED"\)/);
  const stopStart=ea.indexOf('else if(sparam==TIGER_STOP_BUTTON)');
  const stopEnd=ea.indexOf('\n   }\n}',stopStart);
  assert.ok(stopStart>=0&&stopEnd>stopStart);
  const stopBody=ea.slice(stopStart,stopEnd);
  assert.match(stopBody,/g_botStarted=false/);
  assert.doesNotMatch(stopBody,/CloseAllBotPositions|CloseBotPosition|TRADE_ACTION_DEAL/);
});


test("Tiger Scheme refuses implicit or production API endpoints during DEMO validation", () => {
  assert.ok(ea.includes('input string InpLicenseApiUrl = "";'));
  assert.ok(ea.includes('input string InpScalpingDecisionApiUrl = "";'));
  assert.ok(ea.includes('StringFind(InpLicenseApiUrl,"https://traderwin-naq2.vercel.app/")!=0'));
  assert.ok(ea.includes('StringFind(InpScalpingDecisionApiUrl,"https://traderwin-naq2.vercel.app/")!=0'));
});
