import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const helper = await readFile(new URL("../mt5/Include/YoungTigerHmac.mqh", import.meta.url), "utf8");
const script = await readFile(new URL("../mt5/Scripts/YoungTigerHmacConformance.mq5", import.meta.url), "utf8");
const ea = await readFile(new URL("../mt5/Experts/YoungTigerBridge.mq5", import.meta.url), "utf8");

test("MQL5 HMAC helper uses the standard SHA-256 ipad/opad construction", () => {
  assert.match(helper, /CryptEncode\(CRYPT_HASH_SHA256/);
  assert.match(helper, /0x36/);
  assert.match(helper, /0x5C/);
  assert.match(helper, /YT_HMAC_SHA256_BLOCK_SIZE 64/);
  assert.match(helper, /YT_HMAC_SHA256_DIGEST_SIZE 32/);
  assert.match(helper, /YoungTigerHmacSha256/);
});

test("MQL5 HMAC helper exposes constant-time verification and strict signature decoding", () => {
  assert.match(helper, /YoungTigerConstantTimeEqual/);
  assert.match(helper, /YoungTigerVerifyHmacSha256/);
  assert.match(helper, /YoungTigerLowerHexToBytes/);
  assert.match(helper, /YoungTigerBase64ToBytes/);
  assert.match(helper, /CryptDecode\(CRYPT_BASE64/);
  assert.match(helper, /difference \|=/);
});

test("MetaTrader conformance script resolves the helper through a relative MQL5 include path", () => {
  assert.match(script, /^#include "\.\.\\Include\\YoungTigerHmac\.mqh"$/m);
});

test("MetaTrader conformance script covers Node, RFC 4231 long-key and tamper vectors", () => {
  assert.match(script, /a0f2be2e79cbcafd4d4d0e271255831d57136d9a61b8a6bc495d6880caf5b9f9/);
  assert.match(script, /60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54/);
  assert.match(script, /YoungTigerVerifyHmacSha256/);
  assert.match(script, /YoungTigerBase64ToBytes/);
  assert.match(script, /tampered MAC/);
});

test("telemetry EA remains read-only until the verified command parser is integrated", () => {
  assert.doesNotMatch(ea, /YoungTigerVerifyHmacSha256/);
  assert.doesNotMatch(ea, /\bOrderSend(?:Async)?\s*\(/);
  assert.doesNotMatch(ea, /\bCTrade\b/);
  assert.doesNotMatch(ea, /\bPositionClose\s*\(/);
  assert.doesNotMatch(ea, /\bPositionModify\s*\(/);
});
