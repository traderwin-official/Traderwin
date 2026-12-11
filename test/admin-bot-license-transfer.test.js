import test from "node:test";
import assert from "node:assert/strict";
import { createAdminLicenseTransferHandler } from "../handlers/admin/bot-license-transfer.js";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const license = {
  id: "license-1", product_code: "MT5_GOLD_LIFETIME", status: "ACTIVE",
  expires_at: null, bound_mt5_login: "12345678", bound_mt5_server: "OldBroker-Demo"
};
function response() {
  return { statusCode: null, headers: {}, payload: null,
    setHeader(k,v){this.headers[k]=v;},
    status(c){this.statusCode=c;return this;},
    json(p){this.payload=p;return this;}
  };
}
function makeHandler({ auth = "admin-secret", licenseRow = license, updateRow = {id:"license-1"} } = {}) {
  const updates = [];
  const db = { from() {
    return {
      select() { return this; },
      eq() { return this; },
      maybeSingle: async () => ({data:licenseRow,error:null}),
      update(values) { updates.push(values); return this; }
    };
  }};
  // Use a query builder that records the compare-and-swap source identity.
  db.from = () => {
    let updateMode = false;
    const query = {
      select() { return this; },
      eq(key,value) { if(updateMode) updates.push({where:[key,value]}); return this; },
      update(values) { updateMode=true; updates.push({values}); return this; },
      maybeSingle: async () => ({data:updateMode?updateRow:licenseRow,error:null})
    };
    return query;
  };
  const handler = createAdminLicenseTransferHandler({
    createClientImpl: () => db,
    env: {SUPABASE_URL:"https://db.example",SUPABASE_SERVICE_ROLE_KEY:"service-role",TRADERWIN_LICENSE_ADMIN_TOKEN:auth},
    now: () => NOW
  });
  return {handler,updates};
}
function request(overrides={}) {
  return {method:"POST",headers:{"x-traderwin-admin-token":"admin-secret"},
    body:{licenseKey:"TW-AAAA-BBBB-CCCC-DDDD-EEEE-FFFF",
      fromMt5Login:"12345678",fromMt5Server:"OldBroker-Demo",
      toMt5Login:"87654321",toMt5Server:"ExnessKE-MT5Trial10",...overrides}};
}

test("support transfer moves an active license between exact MT5 broker identities without changing EA code",async()=>{
  const {handler,updates}=makeHandler();
  const res=response(); await handler(request(),res);
  assert.equal(res.statusCode,200);
  assert.equal(res.payload.transferred,true);
  assert.equal(res.payload.accountBound,true);
  assert.match(res.payload.message,/no EA source change or recompilation/i);
  assert.ok(updates.some(x=>x.values?.bound_mt5_server==="ExnessKE-MT5Trial10"));
  assert.ok(updates.some(x=>x.where?.[0]==="bound_mt5_login"&&x.where?.[1]==="12345678"));
  assert.ok(updates.some(x=>x.where?.[0]==="bound_mt5_server"&&x.where?.[1]==="OldBroker-Demo"));
  assert.equal(res.headers["Cache-Control"],"no-store, max-age=0");
});

test("transfer rejects a stale source binding and does not update another account",async()=>{
  const {handler,updates}=makeHandler({licenseRow:{...license,bound_mt5_server:"DifferentServer"}});
  const res=response(); await handler(request(),res);
  assert.equal(res.statusCode,409);
  assert.equal(res.payload.transferred,false);
  assert.equal(updates.length,0);
});

test("transfer requires admin authorization and valid distinct account identities",async()=>{
  const {handler}=makeHandler();
  const unauthorized=response();
  await handler({...request(),headers:{"x-traderwin-admin-token":"wrong"}},unauthorized);
  assert.equal(unauthorized.statusCode,401);
  const invalid=response();
  await handler(request({toMt5Login:"123"}),invalid);
  assert.equal(invalid.statusCode,400);
});

test("transfer rejects inactive or non-Tiger licenses",async()=>{
  const {handler}=makeHandler({licenseRow:{...license,status:"REVOKED"}});
  const res=response(); await handler(request(),res);
  assert.equal(res.statusCode,403);
  assert.equal(res.payload.transferred,false);
});
