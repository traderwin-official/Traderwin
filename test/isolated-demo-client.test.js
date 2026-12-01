import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("isolated DEMO identity bridge rejects production and mismatched project refs", async () => {
  const source = await readFile(new URL("../lib/isolated-demo-client.js", import.meta.url), "utf8");
  assert.match(source, /DEMO_SUPABASE_URL/);
  assert.match(source, /DEMO_SUPABASE_SERVICE_ROLE_KEY/);
  assert.match(source, /DEMO_SUPABASE_EXPECTED_PROJECT_REF/);
  assert.match(source, /PRODUCTION_PROJECT_REF/);
  assert.match(source, /ISOLATED_DEMO_PROJECT_REF = "mexyezwhojjjzojvdfzl"/);
  assert.match(source, /actualRef !== expectedRef/);
  assert.match(source, /actualRef !== ISOLATED_DEMO_PROJECT_REF/);
});

test("isolated DEMO bridge copies only verified DEMO metadata and never production broker credentials", async () => {
  const source = await readFile(new URL("../lib/isolated-demo-client.js", import.meta.url), "utf8");
  assert.match(source, /METADATA_ONLY_TOKEN_MARKER/);
  assert.match(source, /real_account_id: null/);
  assert.match(source, /token_type: "METADATA_ONLY"/);
  assert.match(source, /brokerTokenCopied: false/);
  assert.match(source, /account_type: "demo"/);
  assert.doesNotMatch(source, /select\(["']encrypted_access_token/);
  assert.doesNotMatch(source, /encrypted_access_token: connection\./);
  assert.match(source, /real_trading_enabled: false/);
});

test("legacy production Deriv schema uses deriv_account_id as the selected verified DEMO reference", async () => {
  const bridge = await readFile(new URL("../lib/isolated-demo-client.js", import.meta.url), "utf8");
  const callback = await readFile(new URL("../handlers/deriv/callback.js", import.meta.url), "utf8");
  const status = await readFile(new URL("../handlers/deriv/status.js", import.meta.url), "utf8");
  const selection = await readFile(new URL("../handlers/deriv/select-account.js", import.meta.url), "utf8");
  assert.match(bridge, /select\("deriv_account_id,accounts,token_expires_at"\)/);
  assert.match(bridge, /const selectedDemoAccountId = connection\?\.deriv_account_id/);
  assert.match(callback, /deriv_account_id: demoAccountId/);
  assert.doesNotMatch(callback, /demo_account_id:\s*demoAccountId|real_account_id:/);
  assert.match(status, /select\("deriv_account_id,accounts,token_expires_at,connected_at,updated_at"\)/);
  assert.match(selection, /deriv_account_id: accountId/);
  assert.doesNotMatch(selection, /demo_account_id:\s*accountId/);
});
