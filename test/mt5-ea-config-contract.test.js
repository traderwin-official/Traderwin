import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const ea = await readFile(new URL("../mt5/Experts/YoungTigerBridge.mq5", import.meta.url), "utf8");

test("MT5 telemetry EA validates account references as UUID-shaped values", () => {
  assert.match(ea, /bool IsValidAccountRef\(const string value\)/);
  assert.match(ea, /!IsValidAccountRef\(InpAccountRef\)/);
  assert.match(ea, /if\(i == 8 \|\| i == 13 \|\| i == 18 \|\| i == 23\)/);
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

test("MT5 EA remains telemetry-only and has no broker order execution calls", () => {
  assert.match(ea, /TELEMETRY_ONLY/);
  assert.doesNotMatch(ea, /#include\s*<Trade\\Trade\.mqh>/);
  assert.doesNotMatch(ea, /\bCTrade\b|\bOrderSend\s*\(|\bPositionClose\s*\(|\bPositionModify\s*\(/);
});
