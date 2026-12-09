import { createHmac, timingSafeEqual } from "node:crypto";
import { attestMarketEvidence } from "./market-intelligence.js";

const CATEGORIES = new Set([
  "technical", "multi_timeframe", "price_action", "liquidity", "order_flow",
  "sentiment", "news", "volatility", "fundamental"
]);
const DIRECTIONS = new Set(["BUY", "SELL", "NEUTRAL"]);
const FRAMES = ["M1","M2","M3","M5","M10","M15","M30","H1","H2","H4","H6","H8","H12","D1","W1","MN1"];
const CHART = new Set(["technical","multi_timeframe","price_action","liquidity","order_flow","volatility"]);
const finite = Number.isFinite;
const empty = reason => ({ status:"UNAVAILABLE", reason, provider:"SIGNED_MARKET_INTELLIGENCE", evidence:[], newsRisk:null, calendarRisk:null, checkedAt:null });

function verifiedClearance(value, allowlist, now) {
  if (!value || !["CLEAR","BLACKOUT","UNKNOWN"].includes(value.status)) return null;
  const stamp = Date.parse(value.checkedAt || "");
  const sources = Array.isArray(value.sources) ? value.sources : [];
  if (!finite(stamp) || stamp > now || now-stamp > 60_000 || !sources.length ||
      sources.some(source => typeof source !== "string" || !allowlist.includes(source)) ||
      new Set(sources).size !== sources.length ||
      (value.status === "CLEAR" && value.completeness !== "COMPLETE")) return null;
  return {
    provider:"SIGNED_MARKET_INTELLIGENCE", status:value.status,
    completeness:value.completeness === "COMPLETE" ? "COMPLETE" : "UNKNOWN",
    checkedAt:new Date(stamp).toISOString(), sources:[...sources]
  };
}

/**
 * Optional signed independent-provider aggregator for the website Market Analyst.
 * The endpoint receives no candidate direction. Invalid/missing evidence stays UNKNOWN.
 */
export async function loadAnalystIndependentEvidence({
  instrument, timeframe, now=Date.now(), env=process.env, fetchImpl=globalThis.fetch
}={}) {
  const symbol=String(instrument||"").trim().toUpperCase();
  const frame=String(timeframe||"").trim().toUpperCase();
  const prefix="MARKET_ANALYST_INDEPENDENT_EVIDENCE";
  const endpoint=String(env[prefix+"_URL"]||"").trim();
  const token=String(env[prefix+"_API_TOKEN"]||"").trim();
  const secret=String(env[prefix+"_HMAC_SECRET"]||"");
  const allowlist=String(env[prefix+"_SOURCES"]||"").split(",").map(x=>x.trim()).filter(Boolean);
  if(!/^[A-Z0-9_]{2,24}$/.test(symbol)||!FRAMES.includes(frame)||!finite(now)||
     !endpoint||!token||secret.length<32||allowlist.length<3||
     new Set(allowlist).size!==allowlist.length||typeof fetchImpl!=="function")
    return empty("PROVIDER_CONFIGURATION_MISSING_OR_INVALID");
  let url;
  try{url=new URL(endpoint);}catch{return empty("PROVIDER_ENDPOINT_INVALID");}
  if(url.protocol!=="https:"||url.username||url.password||url.hash)
    return empty("PROVIDER_ENDPOINT_MUST_USE_HTTPS");
  try{
    const response=await fetchImpl(url.toString(),{
      method:"POST",
      headers:{Authorization:"Bearer "+token,"Content-Type":"application/json",Accept:"application/json"},
      body:JSON.stringify({schema:"YT_ANALYST_EVIDENCE_REQUEST_V1",instrument:symbol,timeframe:frame,requestedAt:new Date(now).toISOString()}),
      signal:AbortSignal.timeout(5000)
    });
    if(!response?.ok||!String(response.headers?.get?.("content-type")||"").toLowerCase().includes("application/json"))
      return empty("PROVIDER_HTTP_OR_CONTENT_TYPE_FAILURE");
    const envelope=await response.json();
    const signedPayload=typeof envelope?.signedPayload==="string"?envelope.signedPayload:"";
    const signature=typeof envelope?.signature==="string"?envelope.signature.toLowerCase():"";
    if(!signedPayload||!/^[a-f0-9]{64}$/.test(signature))return empty("PROVIDER_SIGNATURE_MISSING");
    const expected=createHmac("sha256",secret).update(signedPayload,"utf8").digest();
    const supplied=Buffer.from(signature,"hex");
    if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))
      return empty("PROVIDER_SIGNATURE_INVALID");
    const payload=JSON.parse(signedPayload);
    const checkedAt=Date.parse(payload?.checkedAt||"");
    if(payload?.schema!=="YT_ANALYST_EVIDENCE_V1"||payload?.completeness!=="COMPLETE"||
       String(payload?.instrument||"").toUpperCase()!==symbol||
       String(payload?.timeframe||"").toUpperCase()!==frame||
       !finite(checkedAt)||checkedAt>now||now-checkedAt>60_000||
       !Array.isArray(payload.evidence)||payload.evidence.length<3||payload.evidence.length>20)
      return empty("PROVIDER_ENVELOPE_INCOMPLETE_STALE_OR_MISMATCHED");
    const evidence=[], seen=new Set();
    for(const item of payload.evidence){
      const source=typeof item?.source==="string"?item.source.trim():"";
      const category=String(item?.category||"").trim().toLowerCase();
      const direction=String(item?.direction||"").trim().toUpperCase();
      const confidence=Number(item?.confidence), stamp=Date.parse(item?.asOf||"");
      if(!source||source==="DERIV"||source==="MT5_TERMINAL"||!allowlist.includes(source)||
         !CATEGORIES.has(category)||!DIRECTIONS.has(direction)||!finite(confidence)||confidence<0||confidence>100||
         !finite(stamp)||stamp>now||now-stamp>300_000||seen.has(source))
        return empty("PROVIDER_EVIDENCE_INVALID_OR_DUPLICATED");
      const row={category,direction,source,confidence,instrument:symbol,asOf:new Date(stamp).toISOString(),
        detail:typeof item.detail==="string"?item.detail.slice(0,240):"Signed independent provider evidence"};
      if(CHART.has(category)){
        if(category==="multi_timeframe"){
          if(!Array.isArray(item.timeframes))return empty("MULTI_TIMEFRAME_EVIDENCE_INVALID");
          const frames=[...new Set(item.timeframes.map(x=>String(x||"").toUpperCase()).filter(x=>FRAMES.includes(x)))];
          if(!frames.includes(frame)||!frames.some(x=>FRAMES.indexOf(x)>FRAMES.indexOf(frame)))
            return empty("MULTI_TIMEFRAME_CONFIRMATION_MISSING");
          row.timeframes=frames;
        }else{
          row.timeframe=String(item.timeframe||"").toUpperCase();
          if(row.timeframe!==frame)return empty("EVIDENCE_TIMEFRAME_MISMATCH");
        }
      }
      seen.add(source);
      evidence.push(attestMarketEvidence(row));
    }
    if(seen.size<3)return empty("INSUFFICIENT_INDEPENDENT_PROVIDERS");
    const newsRisk=verifiedClearance(payload.newsRisk,allowlist,now);
    const calendarRisk=verifiedClearance(payload.calendarRisk,allowlist,now);
    if(!newsRisk||!calendarRisk)return empty("NEWS_OR_CALENDAR_CLEARANCE_UNVERIFIED");
    return {status:"VERIFIED",reason:null,provider:"SIGNED_MARKET_INTELLIGENCE",
      checkedAt:new Date(checkedAt).toISOString(),instrument:symbol,timeframe:frame,
      independentSources:[...seen],evidence,newsRisk,calendarRisk,
      completeness:"COMPLETE",executionAuthorized:false};
  }catch{return empty("PROVIDER_REQUEST_OR_PARSE_FAILED");}
}
