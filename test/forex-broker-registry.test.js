import test from "node:test";
import assert from "node:assert/strict";
import { createForexBrokerAdapterRegistryFromEnv } from "../lib/forex-broker-registry.js";

test("unifies explicitly configured MT4 and MT5 broker adapters",()=>{
 const env={
  MT4_BRIDGE_BROKER_CODES:"FXPRO_MT4",
  FXPRO_MT4_BRIDGE_URL:"https://fxpro.example.test",
  FXPRO_MT4_BRIDGE_API_TOKEN:"fxpro-server-token-long-enough",
  MT5_BRIDGE_BROKER_CODES:"EXNESS_MT5,JUSTMARKETS_MT5",
  EXNESS_MT5_BRIDGE_URL:"https://exness.example.test",
  EXNESS_MT5_BRIDGE_API_TOKEN:"exness-server-token-long-enough",
  JUSTMARKETS_MT5_BRIDGE_URL:"https://justmarkets.example.test",
  JUSTMARKETS_MT5_BRIDGE_API_TOKEN:"justmarkets-server-token-long-enough"
 };
 const registry=createForexBrokerAdapterRegistryFromEnv({env});
 assert.deepEqual(registry.list(),["FXPRO_MT4","EXNESS_MT5","JUSTMARKETS_MT5"]);
 assert.equal(registry.get("FXPRO_MT4").broker,"FXPRO_MT4");
 assert.equal(registry.get("EXNESS_MT5").broker,"EXNESS_MT5");
 assert.deepEqual(registry.getCapabilities("FXPRO_MT4"),{
  readDemo:true,readReal:false,closeDemo:false,closeReal:false,openReal:false
 });
});
test("rejects duplicate codes and malformed extra adapters",()=>{
 const adapter={broker:"EXNESS_MT5",loadSnapshot:async()=>({}),closePosition:async()=>({})};
 const env={
  MT5_BRIDGE_BROKER_CODES:"EXNESS_MT5",
  EXNESS_MT5_BRIDGE_URL:"https://exness.example.test",
  EXNESS_MT5_BRIDGE_API_TOKEN:"exness-server-token-long-enough"
 };
 assert.throws(()=>createForexBrokerAdapterRegistryFromEnv({env,extraAdapters:{EXNESS_MT5:adapter}}),/Duplicate/);
 assert.throws(()=>createForexBrokerAdapterRegistryFromEnv({env,extraAdapters:{BROKEN:{}}}),/Invalid BROKEN/);
});
