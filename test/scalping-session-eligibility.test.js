import test from "node:test";
import assert from "node:assert/strict";
import {scalpingSessionPermissions} from "../lib/scalping-session-eligibility.js";

test("legacy website-paper scalping can never open new positions",()=>{
 for(const input of [
  {},
  {hasOpenTrade:false},
  {hasOpenTrade:true},
  {session:{broker:"DERIV",status:"RUNNING"},preference:{enabled:true,paper_execution_enabled:true,account_mode:"DEMO",execution:"WEBSITE_PAPER_ONLY"},profile:{account_mode:"DEMO"},brokerConnectionVerified:true}
 ]){
  const result=scalpingSessionPermissions(input);
  assert.equal(result.entryEnabled,false);
  assert.equal(result.include,input.hasOpenTrade===true);
  assert.equal(result.manageOpen,input.hasOpenTrade===true);
 }
});

test("only existing legacy positions may be reconciled; no paper entries are eligible",()=>{
 assert.deepEqual(scalpingSessionPermissions({hasOpenTrade:true}),{entryEnabled:false,manageOpen:true,include:true});
 assert.deepEqual(scalpingSessionPermissions({hasOpenTrade:false}),{entryEnabled:false,manageOpen:false,include:false});
});
