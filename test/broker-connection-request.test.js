import test from "node:test";
import assert from "node:assert/strict";
import { normalizeBrokerConnectionRequest } from "../lib/broker-connection-request.js";

test("normalizes broker brand and MT5 transport into a stable adapter code", () => {
  const result = normalizeBrokerConnectionRequest({
    brokerBrand: "Exness",
    transport: "mt5",
    accountMode: "demo",
    serverName: "Exness-MT5Trial9"
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.request, {
    brokerBrand: "Exness",
    adapterCode: "EXNESS_MT5",
    transport: "MT5",
    accountMode: "DEMO",
    serverName: "Exness-MT5Trial9"
  });
});

test("normalizes multi-word broker names and supports each declared transport", () => {
  for (const transport of ["MT4", "MT5", "API", "FIX"]) {
    const result = normalizeBrokerConnectionRequest({
      brokerBrand: "Just Markets",
      transport,
      accountMode: "REAL"
    });
    assert.equal(result.ok, true);
    assert.equal(result.request.adapterCode, "JUST_MARKETS_" + transport);
    assert.equal(result.request.accountMode, "REAL");
  }
});

test("does not accept passwords, tokens or arbitrary broker credentials", () => {
  const result = normalizeBrokerConnectionRequest({
    brokerBrand: "FxPro",
    transport: "MT5",
    accountMode: "DEMO",
    password: "not-accepted",
    apiToken: "not-accepted"
  });
  assert.deepEqual(result, { ok: false, reason: "UNSUPPORTED_FIELDS_NO_CREDENTIALS" });
});

test("rejects invalid broker names, transports, account modes and server strings", () => {
  assert.equal(normalizeBrokerConnectionRequest({ brokerBrand: "", transport: "MT5", accountMode: "DEMO" }).reason, "INVALID_BROKER_BRAND");
  assert.equal(normalizeBrokerConnectionRequest({ brokerBrand: "Example", transport: "UNKNOWN", accountMode: "DEMO" }).reason, "UNSUPPORTED_TRANSPORT");
  assert.equal(normalizeBrokerConnectionRequest({ brokerBrand: "Example", transport: "MT5", accountMode: "LIVE" }).reason, "INVALID_ACCOUNT_MODE");
  assert.equal(normalizeBrokerConnectionRequest({ brokerBrand: "Example", transport: "MT5", accountMode: "DEMO", serverName: "bad;server" }).reason, "INVALID_BROKER_SERVER");
});

test("never treats a setup request as a verified broker connection", () => {
  const result = normalizeBrokerConnectionRequest({ brokerBrand: "Other Broker", transport: "API", accountMode: "DEMO" });
  assert.equal(result.ok, true);
  assert.equal(Object.hasOwn(result.request, "connectionStatus"), false);
  assert.equal(Object.hasOwn(result.request, "verifiedAt"), false);
});
