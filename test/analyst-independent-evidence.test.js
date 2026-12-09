import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { loadAnalystIndependentEvidence } from "../lib/analyst-independent-evidence.js";
import { evaluateMarketCandidate } from "../lib/market-intelligence-gate.js";
import { readFile } from "node:fs/promises";

const NOW=Date.parse("2026-12-09T12:00:00.000Z");
const SECRET="young-tiger-analyst-evidence-hmac-secret-32";
const env={
  MARKET_ANALYST_INDEPENDENT_EVIDENCE_URL:"https://evidence.example.test/analyst",
  MARKET_ANALYST_INDEPENDENT_EVIDENCE_API_TOKEN:"server-only-provider-token",
  MARKET_ANALYST_INDEPENDENT_EVIDENCE_HMAC_SECRET:SECRET,
  MARKET_ANALYST_INDEPENDENT_EVIDENCE_SOURCES:"PROVIDER_ALPHA,PROVIDER_BRAVO,PROVIDER_CHARLIE,PROVIDER_DELTA"
};
function payload(overrides={}) {
  return {
    schema:"YT_ANALYST_EVIDENCE_V1",completeness:"COMPLETE",instrument:"XAUUSD",timeframe:"M15",
    checkedAt:new Date(NOW).toISOString(),
    evidence:[
      {source:"PROVIDER_ALPHA",category:"multi_timeframe",direction:"BUY",confidence:88,asOf:new Date(NOW-1000).toISOString(),timeframes:["M15","H1"]},
      {source:"PROVIDER_BRAVO",category:"price_action",direction:"BUY",confidence:82,asOf:new Date(NOW-1000).toISOString(),timeframe:"M15"},
      {source:"PROVIDER_CHARLIE",category:"liquidity",direction:"NEUTRAL",confidence:80,asOf:new Date(NOW-1000).toISOString(),timeframe:"M15"},
      {source:"PROVIDER_DELTA",category:"sentiment",direction:"NEUTRAL",confidence:70,asOf:new Date(NOW-1000).toISOString()}
    ],
    newsRisk:{status:"CLEAR",completeness:"COMPLETE",checkedAt:new Date(NOW).toISOString(),sources:["PROVIDER_ALPHA"]},
    calendarRisk:{status:"CLEAR",completeness:"COMPLETE",checkedAt:new Date(NOW).toISOString(),sources:["PROVIDER_BRAVO"]},
    ...overrides
  };
}
function response(value) {
  const signedPayload=JSON.stringify(value);
  const signature=createHmac("sha256",SECRET).update(signedPayload,"utf8").digest("hex");
  return {ok:true,headers:{get:n=>n.toLowerCase()==="content-type"?"application/json":null},
    json:async()=>({signedPayload,signature})};
}
const load=(value,extra={})=>loadAnalystIndependentEvidence({
  instrument:"XAUUSD",timeframe:"M15",now:NOW,env:{...env,...extra},
  fetchImpl:async(url,options)=>{assert.equal(url,env.MARKET_ANALYST_INDEPENDENT_EVIDENCE_URL);assert.equal(options.headers.Authorization,"Bearer server-only-provider-token");return response(value);}
});

test("accepts a signed complete bundle with three or more distinct providers and exact timeframe evidence",async()=>{
  const bundle=await load(payload());
  assert.equal(bundle.status,"VERIFIED");
  assert.equal(bundle.evidence.length,4);
  assert.equal(bundle.independentSources.length,4);
  assert.ok(bundle.evidence.every(item=>item.adapterVerified===true));
  assert.equal(bundle.newsRisk.status,"CLEAR");
  assert.equal(bundle.calendarRisk.status,"CLEAR");
  assert.equal(bundle.executionAuthorized,false);
});

test("invalid HMAC, partial, stale, wrong instrument and wrong timeframe all fail closed",async()=>{
  const invalid=[];
  invalid.push(await load(payload({completeness:"PARTIAL"})));
  invalid.push(await load(payload({checkedAt:new Date(NOW-61000).toISOString()})));
  invalid.push(await load(payload({instrument:"EURUSD"})));
  invalid.push(await load(payload({timeframe:"H1"})));
  invalid.push(await load(payload({evidence:payload().evidence.slice(0,2)})));
  invalid.push(await load(payload({evidence:payload().evidence.map((x,i)=>i===0?{...x,asOf:new Date(NOW-301000).toISOString()}:x)})));
  assert.ok(invalid.every(item=>item.status==="UNAVAILABLE"&&item.evidence.length===0));
  const bad=await load(payload(),{MARKET_ANALYST_INDEPENDENT_EVIDENCE_HMAC_SECRET:"wrong-secret-value-at-least-32-characters"});
  assert.equal(bad.status,"UNAVAILABLE");
});

test("duplicate or unallowlisted providers and incomplete clearance cannot be attested",async()=>{
  const base=payload();
  const duplicate=base.evidence.map((x,i)=>i===3?{...x,source:"PROVIDER_ALPHA"}:x);
  const unapproved=base.evidence.map((x,i)=>i===3?{...x,source:"NOT_ALLOWED"}:x);
  const partialClearance={...base.newsRisk,completeness:"PARTIAL"};
  for(const value of [
    {...base,evidence:duplicate},
    {...base,evidence:unapproved},
    {...base,newsRisk:partialClearance},
    {...base,calendarRisk:{...base.calendarRisk,checkedAt:new Date(NOW-61000).toISOString()}}
  ]){
    const result=await load(value);
    assert.equal(result.status,"UNAVAILABLE");
    assert.deepEqual(result.evidence,[]);
  }
});

test("missing provider configuration never creates trusted evidence",async()=>{
  const result=await loadAnalystIndependentEvidence({instrument:"XAUUSD",timeframe:"M15",now:NOW,env:{}});
  assert.equal(result.status,"UNAVAILABLE");
  assert.deepEqual(result.evidence,[]);
});

test("analyst gate accepts verified independent evidence but still never authorizes execution",async()=>{
  const bundle=await load(payload());
  const result=evaluateMarketCandidate({
    instrument:"XAUUSD",timeframe:"M15",direction:"BUY",confidence:90,source:"DERIV",
    asOf:new Date(NOW-1000).toISOString(),evidence:bundle.evidence,now:NOW,
    market:{tradable:true,quoteFresh:true,candleClosed:true},
    risk:{spreadBps:1,maxSpreadBps:3,riskReward:2,minimumRiskReward:1.5,
      entryTriggerConfirmed:true,newsStatus:"CLEAR",independentReferenceRequired:false}
  });
  assert.equal(result.direction,"BUY",JSON.stringify(result));
  assert.equal(result.executionAuthorized,false);
});

test("analyst route sends independent bundle to the shared gate and returns source audit",async()=>{
  const [route,summary]=await Promise.all([
    readFile(new URL("../handlers/analysis/market.js",import.meta.url),"utf8"),
    readFile(new URL("../lib/analyst-research-summary.js",import.meta.url),"utf8")
  ]);
  assert.match(route,/loadAnalystIndependentEvidence\(\{ instrument, timeframe \}\)/);
  assert.match(route,/evidence: independentEvidenceBundle\.evidence/);
  assert.match(route,/independentEvidence: independentEvidenceBundle/);
  assert.match(route,/effectiveNewsRisk/);
  assert.match(route,/effectiveCalendarRisk/);
  assert.match(summary,/independentProviderCount/);
});
