import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStandaloneScalpingDecisionHandler } from "../handlers/bot-license/scalping-decision.js";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const license = {
  id: "license-1", product_code: "MT5_GOLD_LIFETIME", status: "ACTIVE",
  expires_at: null, bound_mt5_login: "12345678", bound_mt5_server: "Broker-Demo"
};
const candles = Array.from({length:40},(_,i)=>({
  epoch: Math.floor(NOW/1000/60)*60 - (40-i)*60,
  open:1.1,high:1.101,low:1.099,close:1.1005
}));
const context = Object.fromEntries([
  ["M15",900],["H1",3600],["H4",14400]
].map(([name,interval])=>[name,Array.from({length:25},(_,i)=>({
  epoch: Math.floor(NOW/1000/interval)*interval - (25-i)*interval,
  open:1.1,high:1.101,low:1.099,close:1.1005
}))]));
function createHandler(overrides={}) {
  const db={from(){const q={select(){return this;},eq(){return this;},maybeSingle:async()=>({data:overrides.license===undefined?license:overrides.license,error:null})};return q;}};
  return createStandaloneScalpingDecisionHandler({
    createClientImpl:()=>db,
    analyse:overrides.analyse||((input)=>{
      assert.equal(input.tick.source,"MT5");
      assert.equal(input.tick.accountMode,"DEMO");
      assert.equal(input.tick.login,"12345678");
      assert.equal(input.tick.server,"Broker-Demo");
      return {direction:"BUY",instrument:"EURUSD",brokerAccountRef:input.tick.accountRef,
        marketDataSource:"MT5",entry:1.1001,stopLoss:1.0991,takeProfit:1.1021,
        riskReward:2,confidence:80,signalAsOf:input.tick.quoteAsOf,reason:"TEST_SHARED_SIGNAL"};
    }),
    getNewsRisk:async()=>({status:"CLEAR",checkedAt:new Date(NOW).toISOString()}),
    getCalendarRisk:async()=>({status:"CLEAR",checkedAt:new Date(NOW).toISOString()}),
    getGoldReference:async()=>({status:"FRESH",provider:"XAUS",asOf:new Date(NOW).toISOString()}),
    compareGold:()=>({status:"PASS",deviationBps:1}),
    getIndependentEvidence:async()=>[],
    ...(overrides.evaluateGate ? {evaluateGate:overrides.evaluateGate} : {}),
    env:{SUPABASE_URL:"https://db.example",SUPABASE_SERVICE_ROLE_KEY:"service-role-test",...(overrides.env||{})},
    now:()=>NOW
  });
}
function request(overrides={}) {
  return {method:"POST",body:{
    licenseKey:"TW-AAAA-BBBB-CCCC-DDDD-EEEE-FFFF",mt5Login:"12345678",
    mt5Server:"Broker-Demo",instrument:"EURUSD",accountMode:"DEMO",
    bid:1.1,ask:1.1001,quoteAgeMs:500,
    candles,trendCandles:Array.from({length:30},(_,i)=>({...candles.at(-1),epoch:Math.floor(NOW/1000/300)*300-(30-i)*300})),
    contextCandles:context,...overrides
  }};
}
function response(){return {statusCode:null,headers:{},payload:null,setHeader(k,v){this.headers[k]=v;},status(c){this.statusCode=c;return this;},json(p){this.payload=p;return this;}};}

test("standalone receives a short-lived decision from the canonical website strategy engine",async()=>{
  let gateInput=null;
  const handler=createStandaloneScalpingDecisionHandler({
    createClientImpl:()=>({from(){const q={select(){return this;},eq(){return this;},maybeSingle:async()=>({data:license,error:null})};return q;}}),
    analyse:input=>({direction:"BUY",instrument:"EURUSD",brokerAccountRef:input.tick.accountRef,marketDataSource:"MT5",
      entry:1.1001,stopLoss:1.0991,takeProfit:1.1021,riskReward:2,confidence:80,
      signalAsOf:input.tick.quoteAsOf,reason:"SHARED_ENGINE"}),
    getNewsRisk:async()=>({status:"CLEAR",checkedAt:new Date(NOW).toISOString()}),
    getCalendarRisk:async()=>({status:"CLEAR",checkedAt:new Date(NOW).toISOString()}),
    getGoldReference:async()=>({status:"FRESH",asOf:new Date(NOW).toISOString()}),
    compareGold:()=>({status:"PASS"}),
    getIndependentEvidence:async()=>[],
    env:{SUPABASE_URL:"https://db.example",SUPABASE_SERVICE_ROLE_KEY:"service-role-test"},
    now:()=>NOW
  });
  // The real shared gate remains authoritative; this test adapter isolates
  // the contract and verifies that the endpoint never authorizes execution.
  const res=response();
  await handler(request(),res);
  assert.equal(res.statusCode,200);
  assert.equal(res.payload.direction,"WAIT"); // no fabricated independent evidence
  assert.equal(res.payload.executionAuthorized,false);
  assert.equal(res.headers["Cache-Control"],"no-store, max-age=0");
});

test("bad account binding and stale quotes fail closed before strategy analysis",async()=>{
  for(const body of [{accountMode:"REAL"},{mt5Login:"87654321"},{quoteAgeMs:20000}]){
    let analysed=false;
    const handler=createHandler({analyse:()=>{analysed=true;return {direction:"WAIT"};}});
    const res=response();await handler(request(body),res);
    assert.notEqual(res.payload.status,"DECISION");
    assert.equal(res.payload.executionAuthorized,false);
    if(body.accountMode==="REAL"||body.mt5Login==="87654321"||body.quoteAgeMs===20000) assert.equal(analysed,false);
  }
});

test("method and invalid payload are rejected with no-store responses",async()=>{
  const handler=createHandler();
  const methodRes=response();await handler({method:"GET"},methodRes);
  assert.equal(methodRes.statusCode,405);
  assert.equal(methodRes.payload.executionAuthorized,false);
  const bodyRes=response();await handler(request({candles:[]}),bodyRes);
  assert.equal(bodyRes.statusCode,400);
  assert.equal(bodyRes.payload.direction,"WAIT");
});

test("only a fresh, account-scoped shared-engine decision with a passing market gate is returned",async()=>{
  const handler=createHandler({
    evaluateGate:async input=>({
      decision:"ALLOW",allowEntries:true,executionAuthorized:false,
      accountMode:"DEMO",instrument:"EURUSD",
      marketIntelligence:{direction:input.direction},
      expiresAtUnix:Math.floor(NOW/1000)+20
    })
  });
  const res=response();await handler(request(),res);
  assert.equal(res.statusCode,200);
  assert.equal(res.payload.status,"DECISION");
  assert.equal(res.payload.strategyVersion,"SHARED_SCALPING_ENGINE_V1");
  assert.equal(res.payload.riskPolicy.maxBotExposures,15);
  assert.equal(res.payload.riskPolicy.riskPerEntryPct,0.25);
  assert.equal(res.payload.riskPolicy.maxTotalOpenRiskPct,2.0);
  assert.equal(res.payload.riskPolicy.dailyLossLimitPct,20);
  assert.equal(res.payload.riskPolicy.portfolioActivationUsd,20);
  assert.equal(res.payload.riskPolicy.portfolioGivebackPct,20);
  assert.equal(res.payload.direction,"BUY");
  assert.equal(res.payload.signalEpoch,candles.at(-1).epoch);
  assert.equal(res.payload.expiresAtUnix,Math.floor(NOW/1000)+5);
  assert.equal(res.payload.executionAuthorized,false);
});

test("standalone EA consumes canonical server decisions rather than authorizing local entry signals",()=>{
  const ea=readFileSync(new URL("../mt5/Experts/TigerSchemeAI.mq5",import.meta.url),"utf8");
  const start=ea.indexOf("void EvaluateAndTradeLocked()");
  const end=ea.indexOf("bool AcquireEntryLock",start);
  assert.ok(start>=0&&end>start,"EA entry routine exists");
  const entryRoutine=ea.slice(start,end);
  assert.match(entryRoutine,/GetSharedScalpingDecision\(tick/);
  assert.doesNotMatch(entryRoutine,/HasSweepContinuation|GetValue\(g_fastEma|g_m15FastEma/);
  assert.match(ea,/quoteAgeMs/);
  for(const timeframe of ["PERIOD_M1","PERIOD_M5","PERIOD_M15","PERIOD_H1","PERIOD_H4"])
    assert.ok(ea.includes("BuildCandleArrayJson("+timeframe),"missing "+timeframe+" candle upload");
  assert.match(ea,/SHARED_SCALPING_ENGINE_V1/);
});

test("standalone returns only a short-lived shared-engine decision after the same DEMO market gate allows it",async()=>{
  let gateInput=null;
  const handler=createHandler({
    evaluateGate:async input=>{
      gateInput=input;
      return {decision:"ALLOW",allowEntries:true,executionAuthorized:false,accountMode:"DEMO",instrument:input.instrument,
        marketIntelligence:{direction:input.direction},executionAuthorized:false,expiresAtUnix:Math.floor(NOW/1000)+30};
    }
  });
  const res=response();
  await handler(request(),res);
  assert.equal(res.statusCode,200);
  assert.equal(res.payload.status,"DECISION",JSON.stringify(res.payload));
  assert.equal(res.payload.direction,"BUY");
  assert.equal(res.payload.strategyVersion,"SHARED_SCALPING_ENGINE_V1");
  assert.equal(res.payload.signalEpoch,candles.at(-1).epoch);
  assert.equal(res.payload.executionAuthorized,false);
  assert.equal(gateInput.accountMode,"DEMO");
  assert.equal(gateInput.instrument,"EURUSD");
  assert.equal(gateInput.direction,"BUY");
  assert.equal(res.payload.expiresAtUnix,Math.floor(NOW/1000)+5);
  assert.equal(res.payload.marketGateExpiresAtUnix,Math.floor(NOW/1000)+30);
});

test("DEMO broker execution authorization is opt-in and remains off by default",async()=>{
  const makeGate=async input=>({
    decision:"ALLOW",allowEntries:true,executionAuthorized:false,accountMode:"DEMO",
    instrument:input.instrument,marketIntelligence:{direction:input.direction},
    expiresAtUnix:Math.floor(NOW/1000)+20
  });
  const disabled=createHandler({evaluateGate:makeGate});
  const off=response(); await disabled(request(),off);
  assert.equal(off.payload.status,"DECISION");
  assert.equal(off.payload.executionAuthorized,false);

  const enabled=createHandler({evaluateGate:makeGate,env:{VERCEL_ENV:"preview",MT5_DEMO_ORDER_EXECUTION_ENABLED:"true",DEMO_SUPABASE_URL:"https://abcdefghijklmnopqrst.supabase.co",DEMO_SUPABASE_SERVICE_ROLE_KEY:"isolated-demo-service-role",DEMO_SUPABASE_EXPECTED_PROJECT_REF:"abcdefghijklmnopqrst"}});
  const on=response(); await enabled(request(),on);
  assert.equal(on.payload.status,"DECISION");
  assert.equal(on.payload.executionAuthorized,true);
  assert.equal(on.payload.marketGateExpiresAtUnix,Math.floor(NOW/1000)+20);

  const production=createHandler({evaluateGate:makeGate,env:{VERCEL_ENV:"production",MT5_DEMO_ORDER_EXECUTION_ENABLED:"true"}});
  const prod=response(); await production(request(),prod);
  assert.equal(prod.payload.status,"DECISION");
  assert.equal(prod.payload.executionAuthorized,false);
});

test("standalone rejects a market gate decision for another direction or instrument",async()=>{
  for(const gate of [
    {decision:"ALLOW",allowEntries:true,accountMode:"DEMO",instrument:"EURUSD",
      marketIntelligence:{direction:"SELL"},executionAuthorized:false,expiresAtUnix:Math.floor(NOW/1000)+30},
    {decision:"ALLOW",allowEntries:true,accountMode:"DEMO",instrument:"GBPUSD",
      marketIntelligence:{direction:"BUY"},executionAuthorized:false,expiresAtUnix:Math.floor(NOW/1000)+30}
  ]) {
    const handler=createHandler({evaluateGate:async()=>gate});
    const res=response();
    await handler(request(),res);
    assert.equal(res.payload.status,"WAIT");
    assert.equal(res.payload.executionAuthorized,false);
  }
});

test("standalone reconstructs broker quote time from server receipt time and measured age",async()=>{
  let captured=null;
  const handler=createHandler({analyse:input=>{captured=input.tick;return {direction:"WAIT"};}});
  const res=response();
  await handler(request({quoteAgeMs:1200}),res);
  assert.equal(res.payload.status,"WAIT");
  assert.equal(Date.parse(captured.quoteAsOf),NOW-1200);
  assert.equal(Date.parse(captured.receivedAt),NOW);
});

test("FXPesa DEMO server binding accepts EGMSecurities-Demo and rejects the LIVE server",async()=>{
  const fxpesaLicense={...license,bound_mt5_server:"EGMSecurities-Demo"};
  const handler=createHandler({
    license:fxpesaLicense,
    analyse:input=>({
      direction:"BUY",instrument:"EURUSD",brokerAccountRef:input.tick.accountRef,
      marketDataSource:"MT5",entry:1.1001,stopLoss:1.0991,takeProfit:1.1021,
      riskReward:2,confidence:80,signalAsOf:input.tick.quoteAsOf,reason:"FXPESA_DEMO_BINDING"
    }),
    evaluateGate:async input=>({
      decision:"ALLOW",allowEntries:true,executionAuthorized:false,
      accountMode:"DEMO",instrument:"EURUSD",
      marketIntelligence:{direction:input.direction},
      expiresAtUnix:Math.floor(NOW/1000)+20
    })
  });
  const demoRes=response();
  await handler(request({mt5Server:"EGMSecurities-Demo"}),demoRes);
  assert.equal(demoRes.payload.status,"DECISION");
  assert.equal(demoRes.payload.executionAuthorized,false);

  const liveRes=response();
  await handler(request({mt5Server:"EGMSecurities-Live"}),liveRes);
  assert.equal(liveRes.statusCode,403);
  assert.equal(liveRes.payload.status,"WAIT");
  assert.equal(liveRes.payload.reason,"LICENSE_OR_ACCOUNT_BINDING_INVALID");
  assert.equal(liveRes.payload.executionAuthorized,false);
});
