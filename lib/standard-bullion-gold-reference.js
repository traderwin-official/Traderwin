const ENDPOINT="https://standardbullion.com/spot-prices.json";
const CACHE_MS=15000;
const MAX_AGE_MS=180000;
let cached=null;
let pending=null;
const finite=Number.isFinite;

function unknown(reason){return {status:"UNKNOWN",reason,provider:"STANDARD_BULLION",price:null,bid:null,ask:null,asOf:null,checkedAt:null};}

/**
 * Independent dealer-price reference. Indicative only; never a tradable quote
 * or a directional signal. Requires source attribution and a fresh timestamp.
 */
export async function getStandardBullionGoldReference({now=Date.now(),fetchImpl=globalThis.fetch}={}){
 if(!finite(now)||typeof fetchImpl!=="function")return unknown("REFERENCE_PROVIDER_UNAVAILABLE");
 if(cached&&now-cached.fetchedAt>=0&&now-cached.fetchedAt<CACHE_MS)return cached.result;
 if(pending)return pending;
 pending=(async()=>{
  try{
   const response=await fetchImpl(ENDPOINT,{headers:{accept:"application/json"},signal:AbortSignal.timeout(5000)});
   if(!response?.ok)return unknown("REFERENCE_PROVIDER_HTTP_ERROR");
   const type=String(response.headers?.get?.("content-type")||"").toLowerCase();
   if(!type.includes("json"))return unknown("REFERENCE_PROVIDER_INVALID_CONTENT_TYPE");
   const body=await response.json();
   const gold=Array.isArray(body?.metals)?body.metals.find(item=>item?.symbol==="XAU"):null;
   const bid=Number(gold?.bid),ask=Number(gold?.ask);
   const stamp=Date.parse(body?.updated);
   if(!gold||!finite(bid)||!finite(ask)||bid<=0||ask<=0||ask<bid||!finite(stamp)||
      body?.source!=="Standard Bullion"||typeof body?.attribution!=="string"||!body.attribution.includes("standardbullion.com"))
    return unknown("REFERENCE_PROVIDER_INVALID_PAYLOAD");
   const age=now-stamp;
   if(age<0||age>MAX_AGE_MS)return unknown("REFERENCE_PRICE_STALE");
   const result={status:"FRESH",reason:null,provider:"STANDARD_BULLION",price:(bid+ask)/2,bid,ask,
    asOf:new Date(stamp).toISOString(),checkedAt:new Date(now).toISOString(),ageMs:age,
    unit:"USD_PER_TROY_OUNCE",indicative:true,executable:false,
    attribution:"Data by Standard Bullion — https://standardbullion.com"};
   cached={fetchedAt:now,result};
   return result;
  }catch{return unknown("REFERENCE_PROVIDER_REQUEST_FAILED");}
  finally{pending=null;}
 })();
 return pending;
}

export function compareGoldReferenceConsensus({brokerMid,xaus,standardBullion,now=Date.now(),maxDeviationBps=50,maxAgeMs=MAX_AGE_MS}={}){
 const refs=[xaus,standardBullion];
 if(!finite(brokerMid)||brokerMid<=0||!finite(now)||!finite(maxDeviationBps)||maxDeviationBps<=0||
    refs.some((ref,index)=>!ref||ref.status!=="FRESH"||
      ref.provider!==(index===0?"XAUS":"STANDARD_BULLION")||
      ref.indicative!==true||ref.executable!==false||!finite(ref.price)||ref.price<=0||
      !finite(Date.parse(ref.asOf))||now-Date.parse(ref.asOf)<0||now-Date.parse(ref.asOf)>maxAgeMs)){
  return {status:"UNKNOWN",reason:"BOTH_INDEPENDENT_GOLD_REFERENCES_NOT_FRESH",deviationBps:null,providers:refs.map(ref=>ref?.provider||null)};
 }
 const [a,b]=refs;
 const brokerDeviations=refs.map(ref=>Math.abs(brokerMid-ref.price)/ref.price*10000);
 const crossDeviationBps=Math.abs(a.price-b.price)/((a.price+b.price)/2)*10000;
 const maxBrokerDeviationBps=Math.max(...brokerDeviations);
 const pass=maxBrokerDeviationBps<=maxDeviationBps&&crossDeviationBps<=maxDeviationBps;
 return {status:pass?"PASS":"BLOCK",reason:pass?null:"INDEPENDENT_GOLD_REFERENCE_DIVERGENCE",
  maxBrokerDeviationBps:Number(maxBrokerDeviationBps.toFixed(2)),crossDeviationBps:Number(crossDeviationBps.toFixed(2)),
  maxDeviationBps,providers:["XAUS","STANDARD_BULLION"],references:refs.map(ref=>({provider:ref.provider,price:ref.price,asOf:ref.asOf,ageMs:now-Date.parse(ref.asOf)}))};
}

export function resetStandardBullionGoldReferenceCacheForTests(){cached=null;pending=null;}
