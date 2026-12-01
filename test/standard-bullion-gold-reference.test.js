import test from "node:test";
import assert from "node:assert/strict";
import {getStandardBullionGoldReference,compareGoldReferenceConsensus,resetStandardBullionGoldReferenceCacheForTests} from "../lib/standard-bullion-gold-reference.js";

const now=Date.parse("2026-11-26T12:00:00.000Z");
const payload=overrides=>({
 source:"Standard Bullion",url:"https://standardbullion.com",unit:"USD per troy ounce",
 updated:new Date(now-15000).toISOString(),
 attribution:"Data by Standard Bullion — https://standardbullion.com",
 metals:[{symbol:"XAU",name:"Gold",ask:4002,bid:3998}],
 ...overrides
});
const response=(body,{ok=true,type="application/json"}={})=>({ok,headers:{get:n=>n==="content-type"?type:null},json:async()=>body});

test("accepts a fresh attributed XAU bid/ask reference",async()=>{
 resetStandardBullionGoldReferenceCacheForTests();
 const result=await getStandardBullionGoldReference({now,fetchImpl:async()=>response(payload())});
 assert.equal(result.status,"FRESH");assert.equal(result.provider,"STANDARD_BULLION");
 assert.equal(result.price,4000);assert.equal(result.bid,3998);assert.equal(result.ask,4002);
 assert.equal(result.indicative,true);assert.equal(result.executable,false);
});

test("stale, malformed, unattributed and unavailable dealer references fail closed",async()=>{
 const cases=[
  payload({updated:new Date(now-240000).toISOString()}),
  payload({updated:"invalid"}),
  payload({attribution:""}),
  payload({metals:[{symbol:"XAU",bid:0,ask:4000}]}),
  payload({source:"Unknown"}),
  payload({metals:[]})
 ];
 for(const body of cases){
  resetStandardBullionGoldReferenceCacheForTests();
  assert.equal((await getStandardBullionGoldReference({now,fetchImpl:async()=>response(body)})).status,"UNKNOWN");
 }
 resetStandardBullionGoldReferenceCacheForTests();
 assert.equal((await getStandardBullionGoldReference({now,fetchImpl:async()=>response({}, {ok:false})})).status,"UNKNOWN");
});

test("dealer reference is cached for 15 seconds",async()=>{
 resetStandardBullionGoldReferenceCacheForTests();let calls=0;
 const fetchImpl=async()=>{calls++;return response(payload());};
 await getStandardBullionGoldReference({now,fetchImpl});
 await getStandardBullionGoldReference({now:now+1000,fetchImpl});
 assert.equal(calls,1);
});

test("gold consensus requires two fresh distinct references aligned with broker",()=>{
 const xaus={status:"FRESH",provider:"XAUS",price:4000,asOf:new Date(now-20000).toISOString(),indicative:true,executable:false};
 const standard={status:"FRESH",provider:"STANDARD_BULLION",price:4001,asOf:new Date(now-15000).toISOString(),indicative:true,executable:false};
 const pass=compareGoldReferenceConsensus({brokerMid:4000.5,xaus,standardBullion:standard,now,maxDeviationBps:10});
 assert.equal(pass.status,"PASS");
 assert.equal(pass.providers.length,2);
 assert.equal(compareGoldReferenceConsensus({brokerMid:4000,xaus,standardBullion:{...standard,price:4050},now,maxDeviationBps:10}).status,"BLOCK");
 assert.equal(compareGoldReferenceConsensus({brokerMid:4000,xaus,standardBullion:null,now}).status,"UNKNOWN");
 assert.equal(compareGoldReferenceConsensus({brokerMid:4000,xaus,standardBullion:{...standard,asOf:new Date(now-240000).toISOString()},now}).status,"UNKNOWN");
 assert.equal(compareGoldReferenceConsensus({brokerMid:4000,xaus,standardBullion:{...standard,executable:true},now}).status,"UNKNOWN");
});
