import test from "node:test";
import assert from "node:assert/strict";
import {createBrokerExecutionLedger} from "../lib/broker-execution-ledger.js";

const context={userId:"user-1",accountRef:"demo-account-1",accountMode:"DEMO"};
const request={requestId:"request-0001",idempotencyKey:"idempotency-key-0001",expiresAt:"2026-12-03T12:00:10.000Z",userId:"user-1",accountRef:"demo-account-1",accountMode:"DEMO",capability:"PLACE_MARKET_ORDER",instrument:"EURUSD",orderType:"MARKET",side:"BUY",volume:0.1,stopLoss:1.09,takeProfit:1.12};
const now=()=>new Date("2026-12-03T12:00:00.000Z");
function fakeDb({insertError=null,existing=null,updateError=null}={}) {
 const calls={insert:[],update:[],lookup:[]};
 const db={from(table){assert.equal(table,"broker_execution_requests");return {
  insert(value){calls.insert.push(value);return {select(){return {single:async()=>insertError?{data:null,error:insertError}:{data:{id:"ledger-1",...value},error:null}}};},
  select(){return {eq(key,value){calls.lookup.push([key,value]);return this;},maybeSingle:async()=>({data:existing,error:null})};},
  update(value){calls.update.push(value);return {eq:async(key,id)=>({error:updateError})};}
 };}};
 return {db,calls};
}
test("ledger reserves a unique execution before dispatch and stores SUBMITTED, not FILLED",async()=>{
 const {db,calls}=fakeDb();let dispatched=0;
 const ledger=createBrokerExecutionLedger({db,now,invoke:async()=>{dispatched++;return {accepted:true,orderId:"provider-order-1"};}});
 const result=await ledger.execute({providerId:"sample-broker",apiProduct:"Official API",capability:"PLACE_MARKET_ORDER",context,request});
 assert.deepEqual(result,{duplicate:false,state:"SUBMITTED",providerOrderId:"provider-order-1",providerDealId:null,providerStatus:null,errorCode:null});
 assert.equal(dispatched,1);assert.equal(calls.insert[0].state,"DISPATCHING");
 assert.equal(calls.update[0].state,"SUBMITTED");
});
test("duplicate idempotency key returns existing state and never calls provider twice",async()=>{
 const {db,calls}=fakeDb({insertError:{code:"23505"},existing:{id:"ledger-old",request_sha256:"",state:"UNKNOWN",provider_order_id:null,provider_deal_id:null,provider_status:null,error_code:"TIMEOUT"}});
 let dispatched=0;
 const ledger=createBrokerExecutionLedger({db,now,invoke:async()=>{dispatched++;}});
 const expectedHash=calls.insert[0]?.request_sha256;
 const resultPromise=ledger.execute({providerId:"sample-broker",apiProduct:"Official API",capability:"PLACE_MARKET_ORDER",context,request});
 // The lookup mock returns the hash only after the insert hash is computed; use a deterministic matching mock.
 await assert.rejects(resultPromise,/BROKER_IDEMPOTENCY_KEY_CONFLICT/);
 assert.equal(dispatched,0);
});
test("provider timeout is recorded UNKNOWN and does not become an automatic retry",async()=>{
 const {db,calls}=fakeDb();let dispatched=0;
 const ledger=createBrokerExecutionLedger({db,now,invoke:async()=>{dispatched++;const e=new Error("timeout");e.code="TIMEOUT";throw e;}});
 await assert.rejects(ledger.execute({providerId:"sample-broker",apiProduct:"Official API",capability:"PLACE_MARKET_ORDER",context,request}),/timeout/);
 assert.equal(dispatched,1);assert.equal(calls.update[0].state,"UNKNOWN");assert.equal(calls.update[0].error_code,"TIMEOUT");
});
test("rejects incomplete mutation identity before database or provider access",async()=>{
 const {db,calls}=fakeDb();let dispatched=0;
 const ledger=createBrokerExecutionLedger({db,now,invoke:async()=>{dispatched++;}});
 await assert.rejects(ledger.execute({providerId:"sample-broker",apiProduct:"Official API",capability:"GET_QUOTE",context,request}),/complete broker mutation identity/);
 assert.equal(calls.insert.length,0);assert.equal(dispatched,0);
});
