import test from "node:test";
import assert from "node:assert/strict";
import {createBrokerExecutionLedger} from "../lib/broker-execution-ledger.js";
import {createApprovedBrokerAdapter} from "../lib/broker-approved-adapter.js";

const context={userId:"user-1",accountRef:"11111111-1111-4111-8111-111111111111",accountMode:"DEMO",jurisdiction:"KE",instrument:"EURUSD",orderType:"MARKET"};
const request={requestId:"request-0001",idempotencyKey:"idempotency-key-0001",expiresAt:"2026-12-03T12:00:10.000Z",userId:"user-1",accountRef:"11111111-1111-4111-8111-111111111111",accountMode:"DEMO",capability:"PLACE_MARKET_ORDER",instrument:"EURUSD",orderType:"MARKET",side:"BUY",volume:0.1,expectedPrice:1.1,clientOrderRef:"yt-order-1",strategyDecisionId:"decision-1",stopLoss:1.09,takeProfit:1.12};
const now=()=>new Date("2026-12-03T12:00:00.000Z");
function makeFillSnapshot({deals,positionId,volume,entryPrice,timestamp="2026-12-03T11:59:59.000Z"}) {
 return {
  accountRef:context.accountRef,accountMode:"DEMO",timestamp,
  positions:[{
   ticket:"400",positionIdentifier:String(positionId),symbol:"EURUSD",direction:"BUY",
   entryPrice,volume,magic:62026001,stopLoss:request.stopLoss,takeProfit:request.takeProfit
  }],
  symbols:[{
   symbol:"EURUSD",point:0.00001,bid:1.09999,ask:1.10001,
   quoteTimeMsc:Date.parse("2026-12-03T11:59:59.500Z"),tradeAllowed:true
  }],
  recentDeals:deals
 };
}
const approval={providerId:"sample-broker",apiProduct:"Official API",status:"DEMO_ONLY",integrationMethod:"OFFICIAL_API",
 termsUrl:"https://broker.example/terms",apiDocsUrl:"https://broker.example/docs",
 reviewedAt:"2026-12-01T00:00:00.000Z",expiresAt:"2027-01-01T00:00:00.000Z",
 evidenceSha256:"a".repeat(64),reviewedBy:"reviewer",automatedTradingAllowed:true,
 thirdPartyAutomationAllowed:true,realExecutionAllowed:false,accountModes:["DEMO"],
 jurisdictions:["KE"],capabilities:["PLACE_MARKET_ORDER"],instruments:["EURUSD"],orderTypes:["MARKET"]};
function makeApprovedAdapter(placeOrder) {
 return createApprovedBrokerAdapter({adapter:{providerId:"sample-broker",apiProduct:"Official API",
  integrationMethod:"OFFICIAL_API",version:"1.0.0",capabilities:["PLACE_MARKET_ORDER"],
  authorize:async()=>({}),discoverCapabilities:async()=>({capabilities:["PLACE_MARKET_ORDER"],accountModes:["DEMO"],instruments:["EURUSD"],orderTypes:["MARKET"]}),normalizeError:error=>error,placeOrder},
  approvalLoader:async()=>approval,now:()=>Date.parse("2026-12-03T12:00:00.000Z")});
}

function fakeDb({insertError=null,existing=null,updateError=null}={}) {
 const calls={insert:[],update:[],updateFilters:[],lookup:[]};let stored=null;
 const db={from(table){assert.equal(table,"broker_execution_requests");return {
  insert(value){
   calls.insert.push(value);stored={id:"ledger-1",...value};
   return {select(){return {single:async()=>insertError
    ? {data:null,error:insertError}
    : {data:stored,error:null}};}};
  },
  select(){
   const filters=[];
   const builder={eq(key,value){calls.lookup.push([key,value]);filters.push([key,value]);return builder;},
    maybeSingle:async()=>{
     const row=typeof existing==="function"?existing(calls):existing||stored;
     if(!row)return {data:null,error:null};
     return {data:row,error:null};
    }};
   return builder;
  },
  update(value){
   calls.update.push(value);
   const filters=[];
   calls.updateFilters.push(filters);
   const builder={eq(key,filterValue){filters.push([key,filterValue]);return builder;},select(){return builder;},
    maybeSingle:async()=>{
     if(stored)stored={...stored,...value};
     return {data:updateError?null:{id:"ledger-1",...value},error:updateError};
    },
    then(resolve,reject){
     if(stored)stored={...stored,...value};
     return Promise.resolve({error:updateError}).then(resolve,reject);
    }};
   return builder;
  }
 };}};
 return {db,calls,getStored:()=>stored};
}
test("ledger reserves a unique execution before dispatch and stores SUBMITTED, not FILLED",async()=>{
 const {db,calls}=fakeDb();let dispatched=0;
 const approvedAdapter=makeApprovedAdapter(async()=>{dispatched++;return {accepted:true,orderId:"provider-order-1"};});
 const ledger=createBrokerExecutionLedger({db,approvedAdapter,now});
 const result=await ledger.execute({capability:"PLACE_MARKET_ORDER",context,request});
 assert.deepEqual(result,{duplicate:false,state:"SUBMITTED",providerOrderId:"provider-order-1",providerDealId:null,providerStatus:null,errorCode:null});
 assert.equal(dispatched,1);assert.equal(calls.insert[0].state,"DISPATCHING");
 assert.equal(calls.update[0].state,"SUBMITTED");
});
test("duplicate idempotency key returns existing state and never calls provider twice",async()=>{
 const {db}=fakeDb({insertError:{code:"23505"},existing:calls=>({
  id:"ledger-old",request_sha256:calls.insert[0].request_sha256,state:"UNKNOWN",
  provider_order_id:null,provider_deal_id:null,provider_status:null,error_code:"TIMEOUT"
 })});
 let dispatched=0;
 const approvedAdapter=makeApprovedAdapter(async()=>{dispatched++;});
 const ledger=createBrokerExecutionLedger({db,approvedAdapter,now});
 const result=await ledger.execute({capability:"PLACE_MARKET_ORDER",context,request});
 assert.equal(result.duplicate,true);assert.equal(result.state,"UNKNOWN");
 assert.equal(dispatched,0);
});
test("same economic intent with a fresh request envelope is an idempotent retry",async()=>{
 const {db,calls}=fakeDb({insertError:{code:"23505"},existing:calls=>({
  id:"ledger-old",request_sha256:calls.insert[0].request_sha256,state:"UNKNOWN",
  provider_order_id:null,provider_deal_id:null,provider_status:null,error_code:"TIMEOUT"
 })});
 let dispatched=0;
 const approvedAdapter=makeApprovedAdapter(async()=>{dispatched++;});
 const ledger=createBrokerExecutionLedger({db,approvedAdapter,now});
 const retry={...request,requestId:"request-0002",expiresAt:"2026-12-03T12:00:20.000Z"};
 const result=await ledger.execute({capability:"PLACE_MARKET_ORDER",context,request:retry});
 assert.equal(result.duplicate,true);
 assert.equal(result.state,"UNKNOWN");
 assert.equal(dispatched,0);
});

test("reusing an idempotency key for a different payload is rejected",async()=>{
 const {db}=fakeDb({insertError:{code:"23505"},existing:{id:"ledger-old",request_sha256:"0".repeat(64),state:"SUBMITTED"}});
 const approvedAdapter=makeApprovedAdapter(async()=>{throw new Error("must not dispatch");});
 const ledger=createBrokerExecutionLedger({db,approvedAdapter,now});
 await assert.rejects(ledger.execute({capability:"PLACE_MARKET_ORDER",context,request}),/BROKER_IDEMPOTENCY_KEY_CONFLICT/);
});
test("provider timeout is recorded UNKNOWN and does not become an automatic retry",async()=>{
 const {db,calls}=fakeDb();let dispatched=0;
 const approvedAdapter=makeApprovedAdapter(async()=>{dispatched++;const e=new Error("timeout");e.code="TIMEOUT";throw e;});
 const ledger=createBrokerExecutionLedger({db,approvedAdapter,now});
 await assert.rejects(ledger.execute({capability:"PLACE_MARKET_ORDER",context,request}),/timeout/);
 assert.equal(dispatched,1);assert.equal(calls.update[0].state,"UNKNOWN");assert.equal(calls.update[0].error_code,"TIMEOUT");
});
test("rejects incomplete mutation identity before database or provider access",async()=>{
 const {db,calls}=fakeDb();let dispatched=0;
 const approvedAdapter=makeApprovedAdapter(async()=>{dispatched++;});
 const ledger=createBrokerExecutionLedger({db,approvedAdapter,now});
 await assert.rejects(ledger.execute({capability:"GET_QUOTE",context,request}),/complete broker mutation identity/);
 assert.equal(calls.insert.length,0);assert.equal(dispatched,0);
});

test("ledger rejects mismatched, expired or incorrectly scoped requests before reserving them",async()=>{
 const {db,calls}=fakeDb();let dispatched=0;
 const approvedAdapter=makeApprovedAdapter(async()=>{dispatched++;});
 const ledger=createBrokerExecutionLedger({db,approvedAdapter,now});
 for(const invalid of [
  {...request,accountRef:"another-account"},
  {...request,accountMode:"REAL"},
  {...request,userId:"another-user"},
  {...request,capability:"CLOSE_POSITION"},
  {...request,expiresAt:"2026-12-03T11:59:59.000Z"}
 ]) {
  await assert.rejects(
   ledger.execute({capability:"PLACE_MARKET_ORDER",context,request:invalid}),
   /BROKER_EXECUTION_REQUEST_INVALID/
  );
 }
 assert.equal(calls.insert.length,0);
 assert.equal(dispatched,0);
});

test("provider references and status are sanitized before durable storage",async()=>{
 const {db,calls}=fakeDb();
 const approvedAdapter=makeApprovedAdapter(async()=>({accepted:true,orderId:"bad/order\nsecret",status:"FILLED\nBearer token"}));
 const ledger=createBrokerExecutionLedger({db,approvedAdapter,now});
 const result=await ledger.execute({capability:"PLACE_MARKET_ORDER",context,request});
 assert.equal(result.providerOrderId,null);
 assert.equal(result.providerStatus,null);
 assert.equal(calls.update[0].provider_order_id,null);
 assert.equal(calls.update[0].provider_status,null);
});

test("broker-confirmed MT5 DEMO fill reconciles the immutable ledger request",async()=>{
 const {db,calls,getStored}=fakeDb();
 const approvedAdapter=makeApprovedAdapter(async()=>({accepted:true,orderId:"100"}));
 const ledger=createBrokerExecutionLedger({db,approvedAdapter,now});
 await ledger.execute({capability:"PLACE_MARKET_ORDER",context,request});
 assert.equal(getStored().request_payload.requestId,request.requestId);
 const snapshot=makeFillSnapshot({positionId:"300",volume:0.1,entryPrice:1.1,deals:[{
  ticket:"200",orderTicket:"100",positionId:"300",symbol:"EURUSD",
  dealType:0,magic:62026001,entryType:0,volume:0.1,price:1.1
 }]});
 const retryRequest={...request,requestId:"request-retry-0002",expiresAt:"2026-12-03T12:00:20.000Z"};
 const result=await ledger.reconcile({
  context,request:retryRequest,botMagicNumber:62026001,snapshot,
  evidence:{terminalStatus:"CONFIRMED",brokerConfirmed:true,symbol:"EURUSD",
   direction:"BUY",brokerOrderId:"100",brokerDealTickets:["200"],
   filledVolume:0.1,averageFillPrice:1.1}
 });
 assert.equal(result.state,"RECONCILED");
 assert.equal(result.providerStatus,"FILLED");
 assert.equal(calls.update.at(-1).reconciliation_evidence_sha256.length,64);
});

test("broker fill reconciliation rejects wrong owner, symbol or broker deal evidence",async()=>{
 const {db}=fakeDb();
 const approvedAdapter=makeApprovedAdapter(async()=>({accepted:true,orderId:"100"}));
 const ledger=createBrokerExecutionLedger({db,approvedAdapter,now});
 await ledger.execute({capability:"PLACE_MARKET_ORDER",context,request});
 const snapshot={accountRef:context.accountRef,accountMode:"DEMO",
  timestamp:"2026-12-03T11:59:59.000Z",positions:[],recentDeals:[{
   ticket:"200",orderTicket:"100",positionId:"300",symbol:"EURUSD",
   dealType:0,magic:62026001,entryType:0,volume:0.1,price:1.1
  }]};
 await assert.rejects(ledger.reconcile({context:{...context,userId:"other-user"},request,
  botMagicNumber:62026001,snapshot,evidence:{terminalStatus:"CONFIRMED",brokerConfirmed:true,
   symbol:"EURUSD",direction:"BUY",brokerOrderId:"100",brokerDealTickets:["200"],
   filledVolume:0.1,averageFillPrice:1.1}}),/IDENTITY_MISMATCH/);
 await assert.rejects(ledger.reconcile({context,request,botMagicNumber:62026001,snapshot,
  evidence:{terminalStatus:"CONFIRMED",brokerConfirmed:true,symbol:"GBPUSD",
   direction:"BUY",brokerOrderId:"100",brokerDealTickets:["200"],
   filledVolume:0.1,averageFillPrice:1.1}}),/evidence does not match/);
});


test("cumulative MT5 partial fills advance monotonically and reconcile only at full requested volume", async () => {
 const {db,calls,getStored}=fakeDb();
 const approvedAdapter=makeApprovedAdapter(async()=>({accepted:true,orderId:"100"}));
 const ledger=createBrokerExecutionLedger({db,approvedAdapter,now});
 await ledger.execute({capability:"PLACE_MARKET_ORDER",context,request});
 const firstDeal={ticket:"201",orderTicket:"100",positionId:"301",symbol:"EURUSD",
  dealType:0,magic:62026001,entryType:0,volume:0.04,price:1.1};
 const firstSnapshot=makeFillSnapshot({positionId:"301",volume:0.04,entryPrice:1.1,deals:[firstDeal]});
 const firstEvidence={terminalStatus:"CONFIRMED",brokerConfirmed:true,symbol:"EURUSD",
  direction:"BUY",brokerOrderId:"100",brokerDealTickets:["201"],
  filledVolume:0.04,averageFillPrice:1.1};
 const first=await ledger.reconcile({context,request,botMagicNumber:62026001,
  snapshot:firstSnapshot,evidence:firstEvidence});
 assert.equal(first.state,"PARTIALLY_RECONCILED");
 assert.equal(first.cumulativeFilledVolume,0.04);
 assert.ok(Math.abs(first.remainingVolume-0.06)<1e-10);
 assert.equal(getStored().state,"PARTIALLY_RECONCILED");
 assert.deepEqual(getStored().cumulative_deal_tickets,["201"]);
 assert.ok(calls.updateFilters[1].some(([key,value])=>key==="cumulative_filled_volume"&&value===0));
 assert.ok(calls.updateFilters[1].some(([key,value])=>key==="cumulative_fill_value"&&value===0));
 const replay=await ledger.reconcile({context,request,botMagicNumber:62026001,
  snapshot:{...firstSnapshot,timestamp:"2026-12-03T12:00:00.000Z"},evidence:firstEvidence});
 assert.equal(replay.duplicate,true);
 assert.equal(calls.update.length,2);
 await assert.rejects(ledger.reconcile({context,request,botMagicNumber:62026001,
  snapshot:{...firstSnapshot,recentDeals:[{...firstDeal,ticket:"202"}]},
  evidence:{...firstEvidence,brokerDealTickets:["202"]}}),/BROKER_CUMULATIVE_FILL_EVIDENCE_REGRESSION/);
 const secondDeal={...firstDeal,ticket:"202",volume:0.06,price:1.1002};
 const cumulativeSnapshot={...firstSnapshot,timestamp:"2026-12-03T12:00:00.000Z",
  recentDeals:[firstDeal,secondDeal]};
 const complete=await ledger.reconcile({context,request,botMagicNumber:62026001,
  snapshot:cumulativeSnapshot,evidence:{...firstEvidence,brokerDealTickets:["201","202"],
   filledVolume:0.1,averageFillPrice:1.10012}});
 assert.equal(complete.state,"RECONCILED");
 assert.equal(complete.providerStatus,"FILLED");
 assert.deepEqual(getStored().cumulative_deal_tickets,["201","202"]);
 assert.equal(Number(getStored().cumulative_filled_volume),0.1);
 assert.equal(calls.update.at(-1).state,"RECONCILED");
 assert.ok(calls.updateFilters.at(-1).some(([key,value])=>key==="cumulative_filled_volume"&&value===0.04));
 assert.ok(calls.updateFilters.at(-1).some(([key,value])=>key==="cumulative_fill_value"&&Math.abs(value-0.044)<1e-10));
});


test("identical broker fill reconciliation replay is idempotent after final commit", async () => {
 const {db}=fakeDb();
 const approvedAdapter=makeApprovedAdapter(async()=>({accepted:true,orderId:"100"}));
 const ledger=createBrokerExecutionLedger({db,approvedAdapter,now});
 await ledger.execute({capability:"PLACE_MARKET_ORDER",context,request});
 const snapshot=makeFillSnapshot({positionId:"300",volume:0.1,entryPrice:1.1,deals:[{
  ticket:"200",orderTicket:"100",positionId:"300",symbol:"EURUSD",
  dealType:0,magic:62026001,entryType:0,volume:0.1,price:1.1
 }]});
 const evidence={terminalStatus:"CONFIRMED",brokerConfirmed:true,symbol:"EURUSD",
  direction:"BUY",brokerOrderId:"100",brokerDealTickets:["200"],
  filledVolume:0.1,averageFillPrice:1.1};
 const first=await ledger.reconcile({context,request,botMagicNumber:62026001,snapshot,evidence});
 const replaySnapshot={...snapshot,timestamp:"2026-12-03T12:00:00.000Z"};
 const replay=await ledger.reconcile({context,request,botMagicNumber:62026001,snapshot:replaySnapshot,evidence});
 assert.equal(first.state,"RECONCILED");
 assert.equal(first.duplicate,false);
 assert.equal(replay.state,"RECONCILED");
 assert.equal(replay.duplicate,true);
 assert.equal(replay.providerDealId,"200");
 const alteredSnapshot={...replaySnapshot,positions:[{...replaySnapshot.positions[0],entryPrice:1.1001}],symbols:[{...replaySnapshot.symbols[0],bid:1.10009,ask:1.1001}],recentDeals:[{...replaySnapshot.recentDeals[0],price:1.1001}]};
 const alteredEvidence={...evidence,averageFillPrice:1.1001};
 await assert.rejects(
  ledger.reconcile({context,request,botMagicNumber:62026001,snapshot:alteredSnapshot,evidence:alteredEvidence}),
  /BROKER_EXECUTION_RECONCILED_EVIDENCE_CONFLICT/
 );
});

test("broker execution ledger refuses REAL account dispatch before any durable reservation",async()=>{
 const {db,calls}=fakeDb();let dispatched=0;
 const approvedAdapter=makeApprovedAdapter(async()=>{dispatched++;});
 const ledger=createBrokerExecutionLedger({db,approvedAdapter,now});
 const realContext={...context,accountMode:"REAL"};
 const realRequest={...request,accountMode:"REAL"};
 await assert.rejects(
  ledger.execute({capability:"PLACE_MARKET_ORDER",context:realContext,request:realRequest}),
  /complete broker mutation identity/
 );
 assert.equal(calls.insert.length,0);
 assert.equal(dispatched,0);
});
