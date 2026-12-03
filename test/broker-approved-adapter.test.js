import test from "node:test";
import assert from "node:assert/strict";
import {createApprovedBrokerAdapter} from "../lib/broker-approved-adapter.js";

const approval={
 providerId:"sample-broker",apiProduct:"Official Trading API",status:"DEMO_ONLY",
 integrationMethod:"OFFICIAL_API",termsUrl:"https://broker.example/terms",
 apiDocsUrl:"https://broker.example/api",reviewedAt:"2026-12-01T00:00:00.000Z",
 expiresAt:"2027-01-01T00:00:00.000Z",evidenceSha256:"a".repeat(64),reviewedBy:"reviewer",
 automatedTradingAllowed:true,thirdPartyAutomationAllowed:true,realExecutionAllowed:false,
 accountModes:["DEMO"],jurisdictions:["KE"],capabilities:["PLACE_MARKET_ORDER","GET_QUOTE","GET_ACCOUNT"],
 instruments:["EURUSD"],orderTypes:["MARKET"]
};
const context={accountMode:"DEMO",jurisdiction:"KE",instrument:"EURUSD",orderType:"MARKET"};
const makeAdapter=overrides=>({
 providerId:"sample-broker",apiProduct:"Official Trading API",integrationMethod:"OFFICIAL_API",
 version:"1.0.0",capabilities:["PLACE_MARKET_ORDER","GET_QUOTE","GET_ACCOUNT"],
 authorize:async()=>({}),normalizeError:error=>error,
 placeOrder:async request=>({accepted:true,request}),getQuote:async()=>({bid:1.1}),getAccount:async()=>({currency:"USD"}),
 ...overrides
});
const now=()=>Date.parse("2026-12-03T12:00:00.000Z");

test("approved dispatcher invokes only capabilities covered by broker approval",async()=>{
 let called=0;
 const adapter=createApprovedBrokerAdapter({adapter:makeAdapter({placeOrder:async()=>{called++;return {accepted:true}}}),approvalLoader:async()=>approval,now});
 assert.deepEqual(await adapter.invoke("PLACE_MARKET_ORDER",context,{}),{accepted:true});
 assert.equal(called,1);
});
test("denied or missing broker approval blocks provider method before dispatch",async()=>{
 let called=0;
 const adapter=createApprovedBrokerAdapter({adapter:makeAdapter({placeOrder:async()=>{called++;}}),approvalLoader:async()=>({...approval,thirdPartyAutomationAllowed:false}),now});
 await assert.rejects(adapter.invoke("PLACE_MARKET_ORDER",context,{}),e=>e.code==="BROKER_AUTOMATION_NOT_PERMITTED");
 assert.equal(called,0);
 const missing=createApprovedBrokerAdapter({adapter:makeAdapter(),approvalLoader:async()=>null,now});
 await assert.rejects(missing.invoke("PLACE_MARKET_ORDER",context,{}),e=>e.code==="BROKER_APPROVAL_MISSING");
});
test("DEMO-only broker approval cannot dispatch REAL operations",async()=>{
 let called=0;
 const adapter=createApprovedBrokerAdapter({adapter:makeAdapter({placeOrder:async()=>{called++;}}),approvalLoader:async()=>approval,now});
 await assert.rejects(adapter.invoke("PLACE_MARKET_ORDER",{...context,accountMode:"REAL"},{}),e=>e.code==="BROKER_ACCOUNT_MODE_NOT_APPROVED");
 assert.equal(called,0);
});
test("dispatcher refuses unsupported capabilities and incomplete scopes",async()=>{
 const adapter=createApprovedBrokerAdapter({adapter:makeAdapter(),approvalLoader:async()=>approval,now});
 await assert.rejects(adapter.invoke("CLOSE_POSITION",context,{}),/BROKER_CAPABILITY_UNAVAILABLE/);
 await assert.rejects(adapter.invoke("PLACE_MARKET_ORDER",{accountMode:"DEMO"},{}),/BROKER_EXECUTION_SCOPE_INCOMPLETE/);
});
test("approval loader receives provider, API product and requested jurisdiction",async()=>{
 let query;
 const adapter=createApprovedBrokerAdapter({adapter:makeAdapter(),approvalLoader:async value=>(query=value,approval),now});
 await adapter.invoke("PLACE_MARKET_ORDER",context,{});
 assert.deepEqual(query,{providerId:"sample-broker",apiProduct:"Official Trading API",jurisdiction:"KE"});
});

test("account-level capability does not require a dummy instrument or order type",async()=>{
 const adapter=createApprovedBrokerAdapter({adapter:makeAdapter(),approvalLoader:async()=>({...approval,capabilities:["GET_ACCOUNT"],instruments:[],orderTypes:[]}),now});
 assert.deepEqual(await adapter.invoke("GET_ACCOUNT",{accountMode:"DEMO",jurisdiction:"KE"}),{currency:"USD"});
});
test("dispatcher rejects an approval record for a different provider or API product",async()=>{
 const adapter=createApprovedBrokerAdapter({adapter:makeAdapter(),approvalLoader:async()=>({...approval,providerId:"other-broker"}),now});
 await assert.rejects(adapter.invoke("PLACE_MARKET_ORDER",context,{}),e=>e.code==="BROKER_APPROVAL_IDENTITY_MISMATCH");
});
