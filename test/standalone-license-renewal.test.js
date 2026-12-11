import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const checkout=readFileSync(new URL("../handlers/bot-shop.js",import.meta.url),"utf8");
const callback=readFileSync(new URL("../handlers/payments/mpesa/bot-shop-callback.js",import.meta.url),"utf8");
const status=readFileSync(new URL("../handlers/bot-shop-status.js",import.meta.url),"utf8");
const admin=readFileSync(new URL("../handlers/admin/bot-license-fulfill.js",import.meta.url),"utf8");
const migration=readFileSync(new URL("../supabase/migrations/202612110001_standalone_bot_license_renewals.sql",import.meta.url),"utf8");
const sqlTest=readFileSync(new URL("./sql/standalone_bot_license_renewal_integration.sql",import.meta.url),"utf8");

test("renewal checkout requires the original monthly key and matching purchase email",()=>{
  assert.match(checkout,/hashLicenseKey\(renewalKey\)/);
  assert.match(checkout,/product\.license_type!==\"MONTHLY\"/);
  assert.match(checkout,/license\.product_code!==product\.product_code/);
  assert.match(checkout,/originalOrder\.customer_email[^\n]+email/);
  assert.match(checkout,/renewal_license_id:renewalLicenseId/);
  assert.match(checkout,/pendingRenewal/);
  assert.match(checkout,/already pending/);
});

test("verified M-Pesa renewal reuses the original license and does not mint or email another key",()=>{
  assert.match(callback,/renewal_license_id/);
  assert.match(callback,/isRenewal\?null:createLicenseKey\(\)/);
  assert.match(callback,/p_renewal_license_id:order\.renewal_license_id\|\|null/);
  assert.match(callback,/if\(!isRenewal\)\{/);
  assert.match(callback,/existing monthly license renewed/);
  assert.match(status,/renewed:Boolean\(order\.renewal_license_id\)/);
  assert.match(admin,/renewal_license_id/);
});

test("renewal migration extends the existing monthly license from its current expiry or now",()=>{
  assert.match(migration,/greatest\(coalesce\(v_license\.expires_at, now\(\)\), now\(\)\) \+ interval '30 days'/);
  assert.match(migration,/update public\.bot_licenses[\s\S]+set status='ACTIVE', expires_at=v_renewed_expiry/);
  assert.match(migration,/bot_license_renewal_events/);
  assert.match(migration,/RENEWAL_CUSTOMER_MISMATCH/);
  assert.match(migration,/revoke all on function public\.fulfill_standalone_bot_order[\s\S]+grant execute[\s\S]+to service_role/i);
});

test("SQL integration covers expired-license renewal, idempotent replay and customer ownership",()=>{
  assert.match(sqlTest,/EXPIRED/);
  assert.match(sqlTest,/ALREADY_FULFILLED/);
  assert.match(sqlTest,/RENEWAL_CUSTOMER_MISMATCH/);
  assert.match(sqlTest,/RENEWAL_CREATED_A_SECOND_LICENSE/);
});
