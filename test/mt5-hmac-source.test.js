import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const helper = await readFile("mt5/Include/YoungTigerHmac.mqh", "utf8");
const conformance = await readFile("mt5/Scripts/YoungTigerHmacConformance.mq5", "utf8");
const expert = await readFile("mt5/Experts/YoungTigerBridge.mq5", "utf8");

test("MQL5 HMAC helper implements SHA-256 ipad/opad and constant-time verification", () => {
  assert.match(helper, /CRYPT_HASH_SHA256/);
  assert.match(helper, /0x36/);
  assert.match(helper, /0x5C/);
  assert.match(helper, /YoungTigerVerifyHmacSha256/);
  assert.match(helper, /YoungTigerConstantTimeEqual/);
  assert.match(helper, /difference \|= \(uint\)\(left\[i\] \^ right\[i\]\)/);
  assert.match(helper, /YoungTigerBase64ToBytes/);
  assert.match(helper, /round_trip != base64/);
  assert.match(helper, /YoungTigerLowerHexToBytes/);
});

test("MQL5 HMAC conformance script covers Node vector, RFC 4231, malformed Base64 and tampering", () => {
  assert.match(conformance, /a0f2be2e79cbcafd4d4d0e271255831d57136d9a61b8a6bc495d6880caf5b9f9/);
  assert.match(conformance, /60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54/);
  assert.match(conformance, /malformed Base64 was accepted/);
  assert.match(conformance, /tampered MAC/);
  assert.match(conformance, /YOUNG TIGER HMAC TEST PASSED/);
});

test("HMAC helper remains isolated; telemetry EA cannot poll commands or trade", () => {
  assert.doesNotMatch(expert, /\/v1\/terminal\/commands/);
  assert.doesNotMatch(expert, /\bOrderSend(?:Async)?\s*\(/);
  assert.doesNotMatch(expert, /\bCTrade\b/);
  assert.doesNotMatch(expert, /\bPositionClose\s*\(/);
  assert.doesNotMatch(expert, /\bPositionModify\s*\(/);
});
