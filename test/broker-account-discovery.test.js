import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeBrokerAccountDiscoveryRequest,
  validateDiscoveredBrokerAccounts
} from "../lib/broker-account-discovery.js";

const scope = { brokerCode: "EXNESS_MT5", accountMode: "DEMO" };
const account = {
  broker: "EXNESS_MT5", accountRef: "demo-100", accountMode: "DEMO",
  serverName: "Exness-MT5Trial", currency: "USD", connected: true
};

test("normalizes broker account discovery scope without accepting browser credentials", () => {
  assert.deepEqual(normalizeBrokerAccountDiscoveryRequest({ brokerCode: "exness_mt5", accountMode: "demo" }), {
    ok: true, request: scope
  });
  assert.equal(normalizeBrokerAccountDiscoveryRequest({ ...scope, password: "secret" }).reason, "INVALID_FIELDS");
  assert.equal(normalizeBrokerAccountDiscoveryRequest({ brokerCode: "Exness MT5", accountMode: "DEMO" }).reason, "INVALID_BROKER_CODE");
  assert.equal(normalizeBrokerAccountDiscoveryRequest({ brokerCode: "EXNESS_MT5", accountMode: "LIVE" }).reason, "INVALID_ACCOUNT_MODE");
});

test("returns only unique, connected accounts matching the exact broker and account mode", () => {
  const result = validateDiscoveredBrokerAccounts([account], scope);
  assert.equal(result.ok, true);
  assert.deepEqual(result.accounts, [account]);
  assert.equal(Object.isFrozen(result.accounts), true);
  assert.equal(Object.isFrozen(result.accounts[0]), true);
});

test("rejects cross-broker, cross-mode, disconnected, duplicate and malformed accounts", () => {
  for (const bad of [
    { ...account, broker: "OTHER_MT5" },
    { ...account, accountMode: "REAL" },
    { ...account, connected: false },
    { ...account, currency: "USDT" },
    { ...account, serverName: "" },
    { ...account, accountRef: "" },
    { ...account, accountRef: "demo-100".repeat(30) }
  ]) assert.equal(validateDiscoveredBrokerAccounts([bad], scope).ok, false);
  assert.equal(validateDiscoveredBrokerAccounts([account, account], scope).reason, "UNVERIFIED_OR_DUPLICATE_ACCOUNT");
  assert.equal(validateDiscoveredBrokerAccounts(Array(51).fill(account), scope).ok, false);
  assert.equal(validateDiscoveredBrokerAccounts({}, scope).ok, false);
});
