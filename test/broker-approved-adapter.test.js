import test from "node:test";
import assert from "node:assert/strict";
import {createApprovedBrokerAdapter,createBrokerApprovalLoader} from "../lib/broker-approved-adapter.js";

const approval={
 providerId:"sample-broker",apiProduct:"Official Trading API",status:"DEMO_ONLY",
 integrationMethod:"OFFICIAL_API",termsUrl:"https://broker.example/terms",
 apiDocsUrl:"https://broker.example/api",reviewedAt:"2026-12-01T00:00:00.000Z",
 expiresAt:"2027-01-01T00:00:00.000Z",evidenceSha256:"a".repeat(64),reviewedBy:"reviewer",
 automatedTradingAllowed:true,thirdPartyAutomationAllowed:true,realExecutionAllowed:false,
 accountModes:["DEMO"],jurisdictions:["KE"],capabilities:["PLACE_MARKET_ORDER","PLACE_LIMIT_ORDER","GET_QUOTE","GET_ACCOUNT"],
 instruments:["EURUSD"],orderTypes:["MARKET"]
};
const context={userId:"user-1",accountRef:"account-1",accountMode:"DEMO",jurisdiction:"KE",instrument:"EURUSD",orderType:"MARKET"};
const makeRequest=(capability,overrides={})=>({requestId:"request-0001",idempotencyKey:"idempotency-key-0001",expiresAt:new Date(Date.parse("2026-12-03T12:00:00.000Z")+10000).toISOString(),userId:"user-1",accountRef:"account-1",accountMode:"DEMO",capability,instrument:"EURUSD",orderType:"MARKET",side:"BUY",volume:0.1,expectedPrice:1.1,clientOrderRef:"yt-123",strategyDecisionId:"decision-123",stopLoss:1.09,takeProfit:1.12,...overrides});
const makeAdapter=overrides=>({
 providerId:"sample-broker",apiProduct:"Official Trading API",integrationMethod:"OFFICIAL_API",
 version:"1.0.0",capabilities:["PLACE_MARKET_ORDER","PLACE_LIMIT_ORDER","GET_QUOTE","GET_ACCOUNT"],
 authorize:async()=>({}),discoverCapabilities:async()=>({capabilities:["PLACE_MARKET_ORDER","PLACE_LIMIT_ORDER","GET_QUOTE","GET_ACCOUNT"],accountModes:["DEMO"],instruments:["EURUSD"],orderTypes:["MARKET","LIMIT"]}),normalizeError:error=>error,
 placeOrder:async request=>({accepted:true,request}),getQuote:async()=>({bid:1.1}),getAccount:async()=>({currency:"USD"}),
 ...overrides
});
const now=()=>Date.parse("2026-12-03T12:00:00.000Z");

test("approved dispatcher invokes only capabilities covered by broker approval",async()=>{
 let called=0;
 const adapter=createApprovedBrokerAdapter({adapter:makeAdapter({placeOrder:async()=>{called++;return {accepted:true}}}),approvalLoader:async()=>approval,now});
 assert.deepEqual(await adapter.invoke("PLACE_MARKET_ORDER",context,makeRequest("PLACE_MARKET_ORDER")),{accepted:true});
 assert.equal(called,1);
});
test("denied or missing broker approval blocks provider method before dispatch",async()=>{
 let called=0;
 const adapter=createApprovedBrokerAdapter({adapter:makeAdapter({placeOrder:async()=>{called++;}}),approvalLoader:async()=>({...approval,thirdPartyAutomationAllowed:false}),now});
 await assert.rejects(adapter.invoke("PLACE_MARKET_ORDER",context,makeRequest("PLACE_MARKET_ORDER")),e=>e.code==="BROKER_AUTOMATION_NOT_PERMITTED");
 assert.equal(called,0);
 const missing=createApprovedBrokerAdapter({adapter:makeAdapter(),approvalLoader:async()=>null,now});
 await assert.rejects(missing.invoke("PLACE_MARKET_ORDER",context,makeRequest("PLACE_MARKET_ORDER")),e=>e.code==="BROKER_APPROVAL_MISSING");
});
test("DEMO-only broker approval cannot dispatch REAL operations",async()=>{
 let called=0;
 const adapter=createApprovedBrokerAdapter({adapter:makeAdapter({placeOrder:async()=>{called++;}}),approvalLoader:async()=>approval,now});
 await assert.rejects(adapter.invoke("PLACE_MARKET_ORDER",{...context,accountMode:"REAL"},makeRequest("PLACE_MARKET_ORDER",{accountMode:"REAL"})),e=>e.code==="PLATFORM_REAL_EXECUTION_LOCKED");
 assert.equal(called,0);
});
test("dispatcher refuses unsupported capabilities and incomplete scopes",async()=>{
 const adapter=createApprovedBrokerAdapter({adapter:makeAdapter(),approvalLoader:async()=>approval,now});
 await assert.rejects(adapter.invoke("CLOSE_POSITION",context,makeRequest("CLOSE_POSITION",{providerPositionId:"pos-1"})),/BROKER_CAPABILITY_UNAVAILABLE/);
 await assert.rejects(adapter.invoke("PLACE_MARKET_ORDER",{accountMode:"DEMO"},makeRequest("PLACE_MARKET_ORDER")),/BROKER_EXECUTION_SCOPE_INCOMPLETE/);
});
test("approval loader receives provider, API product and requested jurisdiction",async()=>{
 let query;
 const adapter=createApprovedBrokerAdapter({adapter:makeAdapter(),approvalLoader:async value=>(query=value,approval),now});
 await adapter.invoke("PLACE_MARKET_ORDER",context,makeRequest("PLACE_MARKET_ORDER"));
 assert.deepEqual(query,{providerId:"sample-broker",apiProduct:"Official Trading API",jurisdiction:"KE"});
});

test("account-level capability does not require a dummy instrument or order type",async()=>{
 const adapter=createApprovedBrokerAdapter({adapter:makeAdapter(),approvalLoader:async()=>({...approval,capabilities:["GET_ACCOUNT"],instruments:[],orderTypes:[]}),now});
 assert.deepEqual(await adapter.invoke("GET_ACCOUNT",context,makeRequest("GET_ACCOUNT",{instrument:undefined,orderType:undefined,side:undefined,volume:undefined,stopLoss:undefined,takeProfit:undefined})),{currency:"USD"});
});
test("dispatcher rejects an approval record for a different provider or API product",async()=>{
 const adapter=createApprovedBrokerAdapter({adapter:makeAdapter(),approvalLoader:async()=>({...approval,providerId:"other-broker"}),now});
 await assert.rejects(adapter.invoke("PLACE_MARKET_ORDER",context,makeRequest("PLACE_MARKET_ORDER")),e=>e.code==="BROKER_APPROVAL_IDENTITY_MISMATCH");
});

test("Supabase approval loader queries the exact provider product and jurisdiction",async()=>{
 const filters=[];
 const row={provider_id:"sample-broker",api_product:"Official Trading API",jurisdiction:"KE"};
 const query={
  select(value){assert.equal(value,"*");return this;},
  eq(key,value){filters.push([key,value]);return this;},
  async maybeSingle(){return {data:row,error:null};}
 };
 const loader=createBrokerApprovalLoader({db:{from(table){assert.equal(table,"broker_provider_approvals");return query;}}});
 assert.equal(await loader({providerId:"sample-broker",apiProduct:"Official Trading API",jurisdiction:"KE"}),row);
 assert.deepEqual(filters,[["provider_id","sample-broker"],["api_product","Official Trading API"],["jurisdiction","KE"]]);
});
test("Supabase approval loader treats missing records as unapproved and database errors as failures",async()=>{
 const missing=createBrokerApprovalLoader({db:{from(){return {select(){return this;},eq(){return this;},async maybeSingle(){return {data:null,error:null};}};}}});
 assert.equal(await missing({providerId:"sample-broker",apiProduct:"Official Trading API",jurisdiction:"KE"}),null);
 const broken=createBrokerApprovalLoader({db:{from(){return {select(){return this;},eq(){return this;},async maybeSingle(){return {data:null,error:new Error("db offline")};}};}}});
 await assert.rejects(broken({providerId:"sample-broker",apiProduct:"Official Trading API",jurisdiction:"KE"}),/BROKER_APPROVAL_LOOKUP_FAILED/);
});

test("REAL remains blocked by the platform gate even with broker REAL approval",async()=>{
 let called=0;
 const realApproval={...approval,status:"APPROVED",realExecutionAllowed:true,accountModes:["DEMO","REAL"]};
 const adapter=createApprovedBrokerAdapter({adapter:makeAdapter({placeOrder:async()=>{called++;}}),approvalLoader:async()=>realApproval,now});
 const realContext={...context,accountMode:"REAL"};
 const realRequest=makeRequest("PLACE_MARKET_ORDER",{accountMode:"REAL"});
 await assert.rejects(adapter.invoke("PLACE_MARKET_ORDER",realContext,realRequest),e=>e.code==="PLATFORM_REAL_EXECUTION_LOCKED");
 assert.equal(called,0);
});

test("provider approval is checked against the exact instrument and order type sent",async()=>{
 let called=0;
 const adapter=createApprovedBrokerAdapter({adapter:makeAdapter({placeOrder:async()=>{called++;}}),approvalLoader:async()=>approval,now});
 await assert.rejects(adapter.invoke("PLACE_MARKET_ORDER",context,makeRequest("PLACE_MARKET_ORDER",{instrument:"GBPUSD"})),e=>e.code==="BROKER_INSTRUMENT_NOT_APPROVED");
 await assert.rejects(adapter.invoke("PLACE_LIMIT_ORDER",context,makeRequest("PLACE_LIMIT_ORDER",{capability:"PLACE_LIMIT_ORDER",orderType:"LIMIT",limitPrice:1.1})),e=>e.code==="BROKER_ORDER_TYPE_NOT_APPROVED");
 assert.equal(called,0);
});

test("REAL user authorization is independently required after the platform gate",async()=>{
 const realApproval={...approval,status:"APPROVED",realExecutionAllowed:true,accountModes:["DEMO","REAL"]};
 const adapter=createApprovedBrokerAdapter({adapter:makeAdapter(),approvalLoader:async()=>realApproval,now,realExecutionGate:async()=>true});
 const realContext={...context,accountMode:"REAL"};
 const realRequest=makeRequest("PLACE_MARKET_ORDER",{accountMode:"REAL"});
 await assert.rejects(adapter.invoke("PLACE_MARKET_ORDER",realContext,realRequest),e=>e.code==="USER_REAL_AUTHORIZATION_REQUIRED");
});

test("runtime broker discovery can narrow advertised capabilities per account",async()=>{
 let called=0;
 const adapter=createApprovedBrokerAdapter({adapter:makeAdapter({
  discoverCapabilities:async()=>({capabilities:["GET_QUOTE"],accountModes:["DEMO"],instruments:["EURUSD"]}),
  placeOrder:async()=>{called++;}
 }),approvalLoader:async()=>approval,now});
 await assert.rejects(adapter.invoke("PLACE_MARKET_ORDER",context,makeRequest("PLACE_MARKET_ORDER")),e=>e.code==="BROKER_RUNTIME_CAPABILITY_UNAVAILABLE");
 assert.equal(called,0);
});
