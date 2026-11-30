import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Deriv REAL snapshot uses a verified REAL OTP session and remains read-only", async () => {
  const source = await readFile(new URL("../handlers/deriv/real-account-snapshot.js", import.meta.url), "utf8");
  assert.match(source, /auth\.getUser/);
  assert.match(source, /requestedAccountId/);
  assert.match(source, /external_account_id", requestedAccountId/);
  assert.match(source, /account_type === "real"/);
  assert.match(source, /\/trading\/v1\/options\/ws\/real/);
  assert.match(source, /accountMode: "REAL"/);
  assert.match(source, /liveOrdersEnabled: false/);
  assert.match(source, /liveValuationVerified: false/);
  assert.match(source, /verifiedUsdValuation: false/);
  assert.match(source, /realOptionsValuationVerified: optionsUsdVerified/);
  assert.match(source, /live_fx_usd_valuation_verified: false/);
  assert.match(source, /execution_authorized: false/);
  assert.doesNotMatch(source, /placeOrder|submitOrder|buy\(/i);
});

test("REAL authorization reloads verified valuation capabilities from the database", async () => {
  const source = await readFile(new URL("../handlers/real/authorization.js", import.meta.url), "utf8");
  assert.match(source, /account_currency,capabilities/);
  assert.match(source, /createRealTradingAuthorization/);
});
