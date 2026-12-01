import test from "node:test";
import assert from "node:assert/strict";
import { createMt4BridgeAdapter } from "../lib/mt4-bridge-adapter.js";
import { createMt4BridgeAdapterRegistryFromEnv } from "../lib/mt4-bridge-registry.js";

const scope={userId:"user-1",accountMode:"DEMO",broker:"FXPRO_MT4",accountRef:"demo-42"};
const payload={
 userId:"user-1",broker:"FXPRO_MT4",accountRef:"demo-42",accountMode:"DEMO",connected:true,
 quoteSource:"MT4_TERMINAL",asOf:new Date(1000000).toISOString(),maxQuoteAgeMs:3000,
 emergency:{marketDataConnected:true,brokerConnected:true,killSwitchActive:false,
 brokerHeartbeatAsOf:new Date(1000000).toISOString()},
 positions:[{ticket:5678,broker:"FXPRO_MT4",accountRef:"demo-42",accountMode:"DEMO",
 source:"BOT",symbol:"XAUUSD",direction:"SELL",volume:0.02,
 unrealizedProfitUsd:3.25,valuationStatus:"VERIFIED"}]
};
function makeAdapter(response=payload,callback=()=>{},opts={}) {
 return createMt4BridgeAdapter({baseUrl:"https://mt4-bridge.example.test",
 apiToken:"server-side-mt4-token-long-enough",brokerCode:"FXPRO_MT4",
 fetchImpl:async(url,options)=>{callback(url,options);return {ok:true,status:200,json:async()=>response};},
 now:()=>1000000,...opts});
}

test("reads and validates a broker/account-scoped MT4 portfolio",async()=>{
 const snapshot=await makeAdapter().loadSnapshot(scope);
 assert.equal(snapshot.positions[0].broker,"FXPRO_MT4");
 assert.equal(snapshot.positions[0].profitUsd,3.25);
 assert.equal(snapshot.maxAgeMs,3000);
});
test("fails closed for wrong broker, stale data and unverified valuation",async()=>{
 await assert.rejects(()=>makeAdapter().loadSnapshot({...scope,broker:"OTHER_MT4"}),/does not match/);
 await assert.rejects(()=>makeAdapter({...payload,asOf:new Date(990000).toISOString()}).loadSnapshot(scope),/STALE_MT4_QUOTES/);
 await assert.rejects(()=>makeAdapter({...payload,positions:[{...payload.positions[0],valuationStatus:"UNKNOWN"}]}).loadSnapshot(scope),/UNVERIFIED_MT4_POSITION/);
});
test("rejects duplicate MT4 position tickets rather than double-counting exposure",async()=>{
 const duplicate={...payload,positions:[payload.positions[0],{...payload.positions[0]}]};
 await assert.rejects(()=>makeAdapter(duplicate).loadSnapshot(scope),/UNVERIFIED_MT4_POSITION/);
});
test("MT4 DEMO close requires opt-in and sends scoped idempotent request",async()=>{
 let captured;
 const pos={accountMode:"DEMO",broker:"FXPRO_MT4",accountRef:"demo-42",brokerPositionId:"5678",source:"BOT"};
 await assert.rejects(()=>makeAdapter({closed:true,status:"DONE"}).closePosition(pos,{idempotencyKey:"k",reason:"risk"}),/disabled/);
 const result=await makeAdapter({closed:true,status:"DONE"},(url,options)=>captured={url,options},{allowDemoClose:true})
 .closePosition(pos,{idempotencyKey:"fxpro-demo-5678",reason:"RISK_GUARD"});
 assert.equal(result.closed,true);
 assert.match(captured.url,/demo-42\/positions\/5678\/close/);
 assert.equal(captured.options.headers["Idempotency-Key"],"fxpro-demo-5678");
});
test("REAL MT4 read and close remain separately disabled by default",async()=>{
 const realScope={...scope,accountMode:"REAL",accountRef:"live-42"};
 await assert.rejects(()=>makeAdapter({...payload,accountMode:"REAL",accountRef:"live-42"}).loadSnapshot(realScope),/disabled/);
 const adapter=makeAdapter({closed:true,status:"DONE"},()=>{},{allowRealClose:true});
 await assert.rejects(()=>adapter.closePosition({accountMode:"REAL",broker:"FXPRO_MT4",
 accountRef:"live-42",brokerPositionId:"9",source:"BOT"},{idempotencyKey:"x",reason:"x"}),/REAL_CLOSE_REQUIRES/);
});
test("constructs MT4 adapters from broker-specific server secrets only",()=>{
 const env={MT4_BRIDGE_BROKER_CODES:"FXPRO_MT4",
 FXPRO_MT4_BRIDGE_URL:"https://fxpro-bridge.example.test",
 FXPRO_MT4_BRIDGE_API_TOKEN:"fxpro-mt4-server-token-long-enough",
 FXPRO_MT4_DEMO_CLOSE_ENABLED:"true"};
 const registry=createMt4BridgeAdapterRegistryFromEnv({env});
 assert.deepEqual(registry.list(),["FXPRO_MT4"]);
 assert.equal(registry.get("FXPRO_MT4").broker,"FXPRO_MT4");
 assert.throws(()=>createMt4BridgeAdapterRegistryFromEnv({env:{MT4_BRIDGE_BROKER_CODES:"FXPRO_MT4"}}),/incomplete/);
});

test("discovers only authenticated-user MT4 accounts with verified identity metadata",async()=>{
 const discovery={broker:"FXPRO_MT4",userId:"11111111-1111-4111-8111-111111111111",accounts:[{
  accountRef:"demo-42",accountMode:"DEMO",serverName:"FxPro-MT4-Demo",currency:"USD",connected:true
 }]};
 let capturedUrl, capturedOptions;
 const adapter=createMt4BridgeAdapter({baseUrl:"https://bridge.example.test",
  apiToken:"server-side-mt4-token-long-enough",brokerCode:"FXPRO_MT4",
  fetchImpl:async (url,options)=>{capturedUrl=url;capturedOptions=options;return {ok:true,status:200,json:async()=>discovery};}});
 const accounts=await adapter.discoverAccounts({userId:"11111111-1111-4111-8111-111111111111",accountMode:"DEMO"});
 assert.equal(accounts[0].accountRef,"demo-42");
 assert.equal(capturedUrl,"https://bridge.example.test/v1/accounts");
 assert.equal(capturedOptions.method,"POST");
 assert.deepEqual(JSON.parse(capturedOptions.body),{userId:"11111111-1111-4111-8111-111111111111",accountMode:"DEMO"});
 await assert.rejects(()=>adapter.discoverAccounts({userId:"",accountMode:"DEMO"}),/authenticated user ID/);
 const mismatch=createMt4BridgeAdapter({baseUrl:"https://bridge.example.test",
  apiToken:"server-side-mt4-token-long-enough",brokerCode:"FXPRO_MT4",
  fetchImpl:async()=>({ok:true,status:200,json:async()=>({...discovery,broker:"OTHER_MT4"})})});
 await assert.rejects(()=>mismatch.discoverAccounts({userId:"11111111-1111-4111-8111-111111111111",accountMode:"DEMO"}),/response identity/);
 const badAccount=createMt4BridgeAdapter({baseUrl:"https://bridge.example.test",
  apiToken:"server-side-mt4-token-long-enough",brokerCode:"FXPRO_MT4",
  fetchImpl:async()=>({ok:true,status:200,json:async()=>({...discovery,accounts:[{...discovery.accounts[0],currency:"USDT"}]})})});
 await assert.rejects(()=>badAccount.discoverAccounts({userId:"11111111-1111-4111-8111-111111111111",accountMode:"DEMO"}),/unverified or duplicate/);
});
