import test from "node:test";
import assert from "node:assert/strict";
import {
  isValidMt5Login,
  isValidMt5Server,
  isLicenseBoundToMt5Account
} from "../lib/standalone-license-policy.js";

test("standalone license accepts only a numeric MT5 login",()=>{
  assert.equal(isValidMt5Login("12345678"),true);
  assert.equal(isValidMt5Login("123"),false);
  assert.equal(isValidMt5Login("1234abc"),false);
  assert.equal(isValidMt5Login("123456789012345678901"),false);
});

test("standalone license validates broker server identifiers without truncation or control characters",()=>{
  assert.equal(isValidMt5Server("Exness-MT5Trial"),true);
  assert.equal(isValidMt5Server("Broker Server 2"),true);
  assert.equal(isValidMt5Server(" Exness-MT5"),false);
  assert.equal(isValidMt5Server("Exness\r\nInjected"),false);
  assert.equal(isValidMt5Server("x".repeat(101)),false);
});

test("an unactivated or differently bound standalone license cannot verify for an account",()=>{
  assert.equal(isLicenseBoundToMt5Account({}, "12345678", "Broker-Demo"),false);
  assert.equal(isLicenseBoundToMt5Account({bound_mt5_login:"12345678",bound_mt5_server:"Broker-Demo"},"12345678","Broker-Demo"),true);
  assert.equal(isLicenseBoundToMt5Account({bound_mt5_login:"12345678",bound_mt5_server:"Broker-Demo"},"87654321","Broker-Demo"),false);
  assert.equal(isLicenseBoundToMt5Account({bound_mt5_login:"12345678",bound_mt5_server:"Broker-Demo"},"12345678","Broker-Live"),false);
});
