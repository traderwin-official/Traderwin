import test from "node:test";
import assert from "node:assert/strict";
import {validateBrokerExecutionAdapter,brokerExecutionAdapterSupports,validateBrokerCapabilityDiscovery} from "../lib/broker-execution-adapter-contract.js";

const base={
  providerId:"sample-broker",
  apiProduct:"Official Trading API",
  integrationMethod:"OFFICIAL_API",
  version:"1.0.0",
  capabilities:["GET_ACCOUNT","GET_QUOTE","PLACE_MARKET_ORDER"],
  authorize:async()=>({ok:true}),
  discoverCapabilities:async()=>({capabilities:["GET_ACCOUNT","GET_QUOTE","PLACE_MARKET_ORDER"],accountModes:["DEMO"],instruments:["EURUSD"],orderTypes:["MARKET"]}),
  getAccount:async()=>({}),
  getPositions:async()=>[],
  getOrders:async()=>[],
  getQuote:async()=>({}),
  getInstrumentSpecification:async()=>({}),
  placeOrder:async()=>({accepted:true}),
  normalizeError:error=>({code:"PROVIDER_ERROR",message:String(error)})
};
test("accepts an adapter that implements every advertised capability",()=>{
 const result=validateBrokerExecutionAdapter(base);
 assert.equal(result.valid,true);
 assert.deepEqual(result.capabilities,base.capabilities);
 assert.equal(brokerExecutionAdapterSupports(base,"PLACE_MARKET_ORDER"),true);
});
test("rejects advertised operations without a provider implementation",()=>{
 const result=validateBrokerExecutionAdapter({...base,capabilities:["GET_QUOTE","CLOSE_POSITION"]});
 assert.equal(result.valid,false);
 assert.ok(result.errors.includes("CAPABILITY_METHOD_MISSING:CLOSE_POSITION"));
 assert.equal(brokerExecutionAdapterSupports({...base,capabilities:["GET_QUOTE","CLOSE_POSITION"]},"GET_QUOTE"),false);
});
test("rejects browser scraping, unknown methods, and malformed adapter identity",()=>{
 assert.ok(validateBrokerExecutionAdapter({...base,integrationMethod:"BROWSER_SCRAPE"}).errors.includes("INTEGRATION_METHOD_UNSUPPORTED"));
 assert.ok(validateBrokerExecutionAdapter({...base,providerId:"../broker"}).errors.includes("PROVIDER_ID_INVALID"));
 assert.ok(validateBrokerExecutionAdapter({...base,capabilities:["MAGIC_ORDER"]}).errors.includes("CAPABILITY_UNRECOGNIZED:MAGIC_ORDER"));
});
test("does not allow malformed optional methods or duplicate capabilities",()=>{
 assert.ok(validateBrokerExecutionAdapter({...base,closePosition:true}).errors.includes("OPTIONAL_METHOD_INVALID:closePosition"));
 assert.ok(validateBrokerExecutionAdapter({...base,capabilities:["GET_QUOTE","GET_QUOTE"]}).errors.includes("CAPABILITIES_INVALID"));
});

test("supports narrow brokers without forcing unrelated optional capabilities",()=>{
 const quoteOnly={
  providerId:"quote-provider",apiProduct:"Market Data API",integrationMethod:"OFFICIAL_WEBSOCKET",
  version:"2.1.0",capabilities:["GET_QUOTE"],authorize:async()=>({ok:true}),discoverCapabilities:async()=>({capabilities:["GET_QUOTE"],accountModes:["DEMO"]}),
  normalizeError:error=>({code:"PROVIDER_ERROR",message:String(error)}),getQuote:async()=>({})
 };
 assert.equal(validateBrokerExecutionAdapter(quoteOnly).valid,true);
});



test("runtime discovery is scoped to account mode instrument and order type",()=>{
 const ceiling=["GET_QUOTE","PLACE_MARKET_ORDER"];
 const discovery={capabilities:ceiling,accountModes:["DEMO"],instruments:["EURUSD"],orderTypes:["MARKET"],rateLimitPerMinute:30};
 assert.equal(validateBrokerCapabilityDiscovery(discovery,ceiling,{accountMode:"DEMO",instrument:"EURUSD",orderType:"MARKET"}).valid,true);
 assert.equal(validateBrokerCapabilityDiscovery(discovery,ceiling,{accountMode:"REAL"}).reason,"BROKER_ACCOUNT_MODE_UNAVAILABLE");
 assert.equal(validateBrokerCapabilityDiscovery(discovery,ceiling,{accountMode:"DEMO",instrument:"GBPUSD"}).reason,"BROKER_INSTRUMENT_UNAVAILABLE");
 assert.equal(validateBrokerCapabilityDiscovery(discovery,ceiling,{accountMode:"DEMO",orderType:"LIMIT"}).reason,"BROKER_ORDER_TYPE_UNAVAILABLE");
 assert.equal(validateBrokerCapabilityDiscovery({...discovery,capabilities:["CLOSE_POSITION"]},ceiling).reason,"BROKER_DISCOVERY_EXCEEDS_ADAPTER_CONTRACT");
});
