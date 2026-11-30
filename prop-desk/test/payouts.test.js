import test from "node:test";
import assert from "node:assert/strict";
import {validatePayoutRecord,payoutSummary} from "../lib/payouts.js";
test("validates payout records",()=>{
 assert.equal(validatePayoutRecord({accountId:"a1",amount:120,status:"PAID",date:"2026-11-30"}).ok,true);
 assert.equal(validatePayoutRecord({accountId:"a1",amount:-1,status:"PAID",date:"2026-11-30"}).ok,false);
});
test("summarises paid and pending payouts without treating requests as income",()=>{
 const r=payoutSummary([
  {accountId:"a",amount:100,status:"PAID",date:"2026-11-30"},
  {accountId:"a",amount:50,status:"REQUESTED",date:"2026-11-30"},
  {accountId:"a",amount:25,status:"APPROVED",date:"2026-11-30"},
  {accountId:"a",amount:10,status:"REJECTED",date:"2026-11-30"}
 ]);
 assert.deepEqual(r,{paid:100,pending:75,rejected:10});
});
