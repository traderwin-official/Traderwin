import test from "node:test";
import assert from "node:assert/strict";
import {validateConnectionRequest,canEnableExecution} from "../lib/connection-contract.js";
test("accepts broker-neutral metadata without collecting credentials",()=>{
 const r=validateConnectionRequest({firmName:"Example Firm",program:"Two step",accountMode:"DEMO",transport:"MT5",brokerServer:"Broker-Demo"});
 assert.equal(r.ok,true);assert.equal(r.request.executionEnabled,false);assert.equal(r.request.state,"REQUESTED");
});
test("rejects missing transport details and browser-supplied secrets",()=>{
 assert.equal(validateConnectionRequest({firmName:"Firm",program:"Eval",accountMode:"DEMO",transport:"MT5"}).ok,false);
 assert.equal(validateConnectionRequest({firmName:"Firm",program:"Eval",accountMode:"DEMO",transport:"API",brokerServer:"API",apiKey:"secret"}).reason,"CLIENT_SUPPLIED_SECRET_REJECTED");
});
test("execution remains disabled until all independent verification gates pass",()=>{
 const c={state:"REQUESTED",executionEnabled:false,adapterVerified:false};
 assert.equal(canEnableExecution(c,{},{}).allowed,false);
 const ready={state:"VERIFIED",executionEnabled:false,adapterVerified:true,accountIdentityVerified:true,termsReviewed:true,demoLifecyclePassed:true,accountMode:"DEMO"};
 const p={verified:true},s={snapshotVerified:true,snapshotSource:"BROKER_READONLY"};
 assert.equal(canEnableExecution(ready,p,s).allowed,true);
 assert.equal(canEnableExecution({...ready,accountMode:"REAL"},p,s).reason,"EXPLICIT_LIVE_AUTHORIZATION_REQUIRED");
 assert.equal(canEnableExecution({...ready,accountMode:"REAL",liveAuthorization:true},p,s).allowed,true);
});
