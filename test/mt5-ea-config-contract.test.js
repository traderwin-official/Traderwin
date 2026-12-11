import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const ea = await readFile(new URL("../mt5/Experts/YoungTigerBridge.mq5", import.meta.url), "utf8");

test("MT5 telemetry EA validates account references as UUID-shaped values", () => {
  assert.match(ea, /bool IsValidAccountRef\(const string value\)/);
  assert.match(ea, /!IsValidAccountRef\(InpAccountRef\)/);
  assert.match(ea, /if\(i == 8 \|\| i == 13 \|\| i == 18 \|\| i == 23\)/);
  assert.ok(ea.includes("if(i == 14 && !(ch >= '1' && ch <= '8')) return false;"));
  assert.ok(ea.includes("if(i == 19 && !(ch == '8' || ch == '9' || ch == 'a' || ch == 'b'"));
});

test("MT5 telemetry EA rejects unsafe HTTP header values before WebRequest", () => {
  assert.match(ea, /bool IsSafeHeaderValue\(const string value, const int min_length, const int max_length\)/);
  assert.match(ea, /if\(ch < 33 \|\| ch > 126\) return false;/);
  assert.match(ea, /!IsSafeHeaderValue\(InpBridgeToken, 24, 512\)/);
  const initStart = ea.indexOf("int OnInit()");
  assert.ok(initStart >= 0);
  assert.ok(ea.indexOf("!IsSafeHeaderValue(InpBridgeToken, 24, 512)", initStart) < ea.indexOf("return INIT_PARAMETERS_INCORRECT;", initStart));
});

test("MT5 telemetry EA constrains bridge URL and symbol allowlist inputs", () => {
  assert.match(ea, /bool IsSafeBridgeUrl\(const string value\)/);
  assert.match(ea, /!IsSafeBridgeUrl\(InpBridgeBaseUrl\)/);
  assert.match(ea, /bool IsSafeSymbolsList\(const string value\)/);
  assert.match(ea, /!IsSafeSymbolsList\(InpSymbolsCSV\)/);
  assert.match(ea, /count > 32/);
  assert.match(ea, /length > 32/);
});

test("MT5 EA has no order-entry or close calls; protection is limited to bot-owned positions", () => {
  assert.match(ea, /request\.action=TRADE_ACTION_SLTP/);
  assert.match(ea, /void ManageBotPositionProtection\(\)/);
  assert.match(ea, /PositionGetInteger\(POSITION_MAGIC\)!=InpBotMagicNumber/);
  assert.match(ea, /bool submitted=OrderSend\(request,result\)/);
  assert.match(ea, /MathAbs\(confirmedTP-originalTP\)>tickSize\*0\.51/);
  assert.match(ea, /long positionIdentifier=PositionGetInteger\(POSITION_IDENTIFIER\)/);
  assert.match(ea, /confirmedIdentifier!=positionIdentifier/);
  assert.match(ea, /confirmedMagic!=InpBotMagicNumber \|\| confirmedType!=type/);
  assert.match(ea, /MathAbs\(confirmedEntry-entry\)>tickSize\*0\.51/);
  assert.match(ea, /MathAbs\(confirmedVolume-originalVolume\)>1e-8/);
  assert.match(ea, /int CurrentBrokerUtcOffsetSeconds\(\)/);
  assert.match(ea, /MathRound\(\(double\)\(serverNow-utcNow\)\/60\.0\)\*60/);
  assert.match(ea, /epoch=\(long\)rates\[i\]\.time-\(long\)brokerUtcOffsetSeconds/);
  assert.match(ea, /quoteTimeUtcMsc=tick\.time_msc-\(long\)brokerUtcOffsetSeconds\*1000/);
  assert.match(ea, /tick\.bid, tick\.ask, quoteTimeUtcMsc/);
  assert.match(ea, /serverNowMs=\(long\)TimeTradeServer\(\)\*1000\+999/);
  assert.match(ea, /quoteAgeMs=serverNowMs-tick\.time_msc/);
  assert.match(ea, /quoteAgeMs<0 \|\| quoteAgeMs>3000/);
  assert.doesNotMatch(ea, /TimeGMT\(\).*tick\.time_msc|tick\.time_msc.*TimeGMT\(\)/);
  assert.doesNotMatch(ea, /TRADE_ACTION_DEAL|TRADE_ACTION_PENDING|\bPositionClose\s*\(/);
});

test("MT5 EA command control is opt-in, DEMO-only, journaled and does not submit trades", () => {
  assert.match(ea, /InpEnableDemoCommandControl = false/);
  assert.match(ea, /void PollDemoCommands\(\)/);
  assert.match(ea, /\/v1\/terminal\/commands\.txt/);
  assert.match(ea, /\/ack\.txt/);
  assert.match(ea, /IsBoundDemoAccountCurrent\(\)/);
  assert.match(ea, /if\(CurrentAccountMode\(\) != "DEMO"\)/);
  assert.match(ea, /AppendLedger\(f\[1\],f\[5\],"PENDING","UNKNOWN"\)/);
  assert.match(ea, /FindLedgerResult\(f\[1\]/);
  assert.match(ea, /GlobalVariablesFlush\(\)/);
  assert.match(ea, /DEMO_CONTROL_V1/);
  assert.match(ea, /ManageBotPositionProtection\(\)/);
  assert.doesNotMatch(ea, /TRADE_ACTION_DEAL|TRADE_ACTION_PENDING|\bPositionClose\s*\(/);
  const timerStart = ea.indexOf("void OnTimer()");
  const deinitStart = ea.indexOf("void OnDeinit(", timerStart);
  assert.ok(timerStart >= 0 && deinitStart > timerStart);
  const timerBody = ea.slice(timerStart, deinitStart);
  assert.match(timerBody, /PublishSnapshot\(\);/);
  assert.match(timerBody, /PollDemoCommands\(\);/);
  assert.match(timerBody, /ManageBotPositionProtection\(\);/);
});

test("MT5 DEMO execution and protection stay bound to the original broker login and server", () => {
  assert.match(ea, /long g_bound_login = 0/);
  assert.match(ea, /string g_bound_server = ""/);
  assert.match(ea, /bool IsBoundDemoAccountCurrent\(\)/);
  assert.match(ea, /AccountInfoInteger\(ACCOUNT_LOGIN\)==g_bound_login/);
  assert.match(ea, /AccountInfoString\(ACCOUNT_SERVER\)==g_bound_server/);
  assert.match(ea, /g_bound_login=\(long\)AccountInfoInteger\(ACCOUNT_LOGIN\)/);
  assert.match(ea, /g_bound_server=AccountInfoString\(ACCOUNT_SERVER\)/);
  assert.match(ea, /if\(!IsBoundDemoAccountCurrent\(\) \|\| !IsAsciiLine\(line,512\)\)/);
  assert.match(ea, /Original DEMO account binding changed; telemetry and management halted/);
});

test("MT5 telemetry EA timer cadence is bounded and initialization fails closed on invalid configuration", () => {
  assert.match(ea, /InpHeartbeatSeconds < 1 \|\| InpHeartbeatSeconds > 10/);
  assert.match(ea, /input bool\s+InpEmergencyStopActive = true;/);
  assert.match(ea, /InpHttpTimeoutMs < 500 \|\| InpHttpTimeoutMs > 10000/);
  assert.match(ea, /return INIT_PARAMETERS_INCORRECT;/);
  assert.match(ea, /return INIT_FAILED;/);
});

test("MT5 EA rejects START_BOT until a broker order executor exists and replays rejection", () => {
  const startGuard = ea.indexOf('if(f[4]=="START_BOT")');
  const stopStart = ea.indexOf("// STOP persists intent", startGuard);
  assert.ok(startGuard >= 0 && stopStart > startGuard);
  const guard = ea.slice(startGuard, stopStart);
  assert.match(guard, /no strategy or broker order executor/i);
  assert.match(guard, /AppendLedger\(f\[1\],f\[5\],"REJECTED","UNKNOWN"\)/);
  assert.match(guard, /PostAck\(f\[1\],f\[1\],"REJECTED","UNCONFIRMED","UNKNOWN"\)/);
  assert.match(ea, /if\(outcome=="REJECTED"\)/);
  assert.match(ea, /bool CancelBotPendingOrders\(\)/);
  assert.match(ea, /bool IsBotPendingOrderType\(const ENUM_ORDER_TYPE type\)/);
  assert.match(ea, /request\.action=TRADE_ACTION_REMOVE/);
  assert.match(ea, /OrderGetInteger\(ORDER_MAGIC\)!=InpBotMagicNumber/);
  assert.match(ea, /pending-order inventory row\. Index=/);
  assert.match(ea, /final pending-order inventory is incomplete\. Index=/);
  assert.match(ea, /if\(ticket==0 \|\| !OrderSelect\(ticket\)\)[\s\S]*?allConfirmed=false/);
  assert.match(ea, /if\(remainingTicket==0 \|\| !OrderSelect\(remainingTicket\)\)[\s\S]*?allConfirmed=false/);
  assert.match(ea, /if\(outcome=="PENDING" && f\[4\]=="STOP_BOT"\)/);
  assert.match(ea, /bool ApplyStopCommand\(const string commandId,const string idem\)/);
  assert.match(ea, /return ApplyStopCommand\(f\[1\],f\[5\]\)/);
  assert.match(ea, /Existing bot positions remain open and protected/);
  assert.match(ea, /PostAck\(f\[1\],eventId,"REJECTED","UNCONFIRMED","UNKNOWN"\)/);
});

test("MT5 EA command journal fails closed on malformed or conflicting persisted records", () => {
  assert.match(ea, /bool IsValidLedgerRecord\(const string &fields\[\],const int count\)/);
  assert.match(ea, /if\(!IsValidLedgerRecord\(f,count\)\)/);
  assert.match(ea, /idem="CORRUPT"; eventId=commandId; outcome="UNKNOWN"; state="UNKNOWN";/);
  assert.match(ea, /if\(idem=="CORRUPT"\)/);
  assert.match(ea, /PostAck\(f\[1\],f\[1\],"UNKNOWN","UNCONFIRMED","UNKNOWN"\)/);
  assert.match(ea, /finalSize==size\+rowBytes/);
  assert.match(ea, /size\+rowBytes>\(ulong\)InpCommandLedgerMaxBytes/);
});

test("MT5 EA journal writes exactly one newline byte per record", () => {
  assert.match(ea, /FileWriteString\(handle,candidate\+"\\n"\)/);
  assert.doesNotMatch(ea, /FileWriteString\(handle,candidate\+"\\\\n"\)/);
});

test("MT5 EA journal enforces monotonic command outcome transitions", () => {
  assert.match(ea, /else if\(outcome=="PENDING"\)/);
  assert.match(ea, /validTransition=\(f\[3\]=="APPLIED" \|\| f\[3\]=="UNKNOWN"\)/);
  assert.match(ea, /validTransition=\(outcome==f\[3\] && state==f\[4\]\)/);
  assert.match(ea, /if\(!validTransition\)/);
});

test("MT5 EA withholds account snapshots when position, pending-order or deal inventory is incomplete", () => {
  assert.match(ea, /bool g_snapshot_inventory_complete = true/);
  assert.match(ea, /cannot inspect position inventory row/);
  assert.match(ea, /configured symbol is unavailable/);
  assert.match(ea, /configured symbol has no valid broker tick/);
  assert.match(ea, /pending-order inventory exceeds the 500-record safety bound/);
  assert.match(ea, /cannot inspect pending-order inventory row/);
  assert.match(ea, /recent broker deal history exceeds the 500-record safety bound/);
  assert.match(ea, /for\(int i = 0; i < total; i\+\+\)/);
  assert.match(ea, /broker deal history could not be selected/);
  const publishStart = ea.indexOf("void PublishSnapshot()");
  const publishEnd = ea.indexOf("int OnInit()", publishStart);
  const publish = ea.slice(publishStart, publishEnd);
  const positionsAt = publish.indexOf("BuildPositionSnapshots()");
  const pendingAt = publish.indexOf("BuildPendingOrderSnapshots()");
  const dealsAt = publish.indexOf("BuildRecentDealSnapshots()");
  const completenessGateAt = publish.indexOf("if(!g_snapshot_inventory_complete)");
  const snapshotSendAt = publish.indexOf('SendJson("/v1/terminal/snapshot", snapshot)');
  assert.ok(publish.includes('SendJson("/v1/terminal/heartbeat", heartbeat)'));
  assert.match(publish, /killSwitchActive[\s\S]*InpEmergencyStopActive/);
  assert.ok(positionsAt >= 0 && positionsAt < pendingAt && pendingAt < dealsAt);
  assert.ok(dealsAt < completenessGateAt && completenessGateAt < snapshotSendAt);
  assert.match(publish, /withheld account snapshot/);
});

test("MT5 EA publishes broker inventory during candle warm-up and attaches only complete timeframe arrays", () => {
  assert.match(ea, /string BuildCandleSnapshots\(const string symbol,const ENUM_TIMEFRAMES timeframe,const int count\)/);
  assert.match(ea, /CopyRates\(symbol,timeframe,1,count,rates\)/);
  assert.match(ea, /BuildCandleSnapshots\(symbol,PERIOD_M1,180\)/);
  assert.match(ea, /BuildCandleSnapshots\(symbol,PERIOD_M5,120\)/);
  assert.match(ea, /BuildCandleSnapshots\(symbol,PERIOD_M15,60\)/);
  assert.match(ea, /BuildCandleSnapshots\(symbol,PERIOD_H1,40\)/);
  assert.match(ea, /BuildCandleSnapshots\(symbol,PERIOD_H4,30\)/);
  assert.match(ea, /m15Candles.*h4Candles/);
  assert.match(ea, /candle history invalid or out of order; broker snapshot remains publishable/);
  assert.match(ea, /candle history unavailable; broker snapshot remains publishable/);
  assert.match(ea, /m1Candles!="" && m5Candles!="" && m15Candles!="" && h1Candles!="" && h4Candles!=""/);
  const candleStart = ea.indexOf("string BuildCandleSnapshots(");
  const symbolStart = ea.indexOf("string BuildSymbolSnapshots()", candleStart);
  const candleBuilder = ea.slice(candleStart, symbolStart);
  assert.doesNotMatch(candleBuilder, /g_snapshot_inventory_complete/);
  assert.match(candleBuilder, /return "";/);
  assert.match(ea, /json\+=symbolJson;/);
});

test("MT5 bridge publishes broker-calculated stop risk for bot positions and pending orders", () => {
  assert.match(ea, /stopRiskAccountCurrency/);
  assert.match(ea, /stopRiskStatus/);
  assert.match(ea, /OrderCalcProfit\(riskOrderType,symbol,positionVolume,entryPrice,stopLoss,pnlAtStop\)/);
  assert.match(ea, /OrderCalcProfit\(riskOrderType,symbol,currentVolume,riskEntryPrice,stopLoss,pnlAtStop\)/);
  assert.match(ea, /riskEntryPrice=OrderGetDouble\(ORDER_PRICE_STOPLIMIT\)/);
  assert.match(ea, /stopRiskStatus=\"VERIFIED\"/);
  assert.match(ea, /MathCeil\(MathMax\(0\.0,-pnlAtStop\)\*100000000\.0\)\/100000000\.0/);
  assert.match(ea, /bot position stop risk cannot be verified/);
  assert.match(ea, /bot pending-order stop risk cannot be verified/);
});
