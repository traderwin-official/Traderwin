import {createHash} from "node:crypto";
import {isApprovedBrokerAdapter} from "./broker-approved-adapter.js";
import {validateBrokerExecutionRequest} from "./broker-execution-request.js";

function canonical(value) {
 if(Array.isArray(value))return value.map(canonical);
 if(value&&typeof value==="object")return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
 return value;
}
function sha256(value) {
 return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}
function safeRef(value) {
 return typeof value==="string"&&value.length>0&&value.length<=128&&/^[A-Za-z0-9._:-]+$/.test(value)?value:null;
}
function safeStatus(value) {
 return typeof value==="string"&&value.length<=80&&/^[A-Z][A-Z0-9_:-]*$/.test(value)?value:null;
}
function safeCode(value) {
 return typeof value==="string"&&/^[A-Z0-9_:-]{1,80}$/.test(value)?value:"BROKER_PROVIDER_ERROR";
}

/**
 * Durable no-blind-retry wrapper for broker mutations. The adapter callback
 * must itself be the approval-enforced dispatcher. A duplicate key returns
 * the recorded state and never calls the broker a second time.
 */
export function createBrokerExecutionLedger({db,approvedAdapter,now=()=>new Date()}={}) {
 if(!db||typeof db.from!=="function"||!isApprovedBrokerAdapter(approvedAdapter)||
    typeof approvedAdapter.invoke!=="function"||typeof approvedAdapter.providerId!=="string"||
    typeof approvedAdapter.apiProduct!=="string"||typeof now!=="function") {
  throw new TypeError("A service-role database client, approval-enforced broker adapter and clock are required.");
 }
 return Object.freeze({
  async execute({capability,context,request}={}) {
   if(!["PLACE_MARKET_ORDER","PLACE_LIMIT_ORDER","PLACE_STOP_ORDER","PLACE_STOP_LIMIT_ORDER","MODIFY_POSITION","CANCEL_ORDER","CLOSE_POSITION"].includes(capability)||
      !context?.userId||!context?.accountRef||!request?.requestId||!request?.idempotencyKey) {
    throw new TypeError("A complete broker mutation identity is required.");
   }
   const clockValue=now();
   const nowMs=clockValue instanceof Date?clockValue.getTime():NaN;
   const validation=validateBrokerExecutionRequest({capability,context,request,now:nowMs});
   if(!validation.valid)throw new TypeError("BROKER_EXECUTION_REQUEST_INVALID:"+validation.reason);
   const requestHash=sha256({capability,context,request});
   const record={
    provider_id:approvedAdapter.providerId,api_product:approvedAdapter.apiProduct,user_id:context.userId,
    account_ref:context.accountRef,account_mode:context.accountMode,capability,
    request_id:request.requestId,idempotency_key:request.idempotencyKey,
    request_sha256:requestHash,state:"DISPATCHING",updated_at:now().toISOString()
   };
   const inserted=await db.from("broker_execution_requests").insert(record)
    .select("id,request_sha256,state,provider_order_id,provider_deal_id,provider_status,error_code").single();
   if(inserted.error||!inserted.data) {
    if(inserted.error?.code!=="23505")throw new Error("BROKER_EXECUTION_LEDGER_INSERT_FAILED");
    const existing=await db.from("broker_execution_requests")
     .select("id,request_sha256,state,provider_order_id,provider_deal_id,provider_status,error_code")
     .eq("provider_id",approvedAdapter.providerId).eq("api_product",approvedAdapter.apiProduct)
     .eq("account_ref",context.accountRef).eq("idempotency_key",request.idempotencyKey).maybeSingle();
    if(existing.error||!existing.data)throw new Error("BROKER_EXECUTION_LEDGER_LOOKUP_FAILED");
    if(existing.data.request_sha256!==requestHash)throw new Error("BROKER_IDEMPOTENCY_KEY_CONFLICT");
    return {duplicate:true,state:existing.data.state,providerOrderId:existing.data.provider_order_id||null,
     providerDealId:existing.data.provider_deal_id||null,providerStatus:existing.data.provider_status||null,
     errorCode:existing.data.error_code||null};
   }
   const id=inserted.data.id;
   let response;
   try {
    response=await approvedAdapter.invoke(capability,context,request);
   } catch(error) {
    const code=safeCode(error?.code||error?.message);
    const updated=await db.from("broker_execution_requests")
     .update({state:"UNKNOWN",error_code:code,updated_at:now().toISOString()}).eq("id",id);
    if(updated.error)throw new Error("BROKER_EXECUTION_STATE_UNKNOWN_LEDGER_UPDATE_FAILED");
    throw error;
   }
   const rejected=response?.status==="REJECTED"||response?.accepted===false;
   const state=rejected?"REJECTED":response?.accepted===true||["ACCEPTED","SUBMITTED","FILLED","PARTIALLY_FILLED"].includes(response?.status)?"SUBMITTED":"UNKNOWN";
   const providerOrderId=safeRef(response?.providerOrderId)||safeRef(response?.orderId);
   const providerDealId=safeRef(response?.providerDealId)||safeRef(response?.dealId);
   const providerStatus=safeStatus(response?.status);
   const errorCode=rejected?safeCode(response?.errorCode||"BROKER_ORDER_REJECTED"):null;
   const updated=await db.from("broker_execution_requests").update({
    state,provider_order_id:providerOrderId,provider_deal_id:providerDealId,
    provider_status:providerStatus,error_code:errorCode,updated_at:now().toISOString()
   }).eq("id",id);
   if(updated.error)throw new Error("BROKER_EXECUTION_STATE_UNKNOWN_LEDGER_UPDATE_FAILED");
   return {duplicate:false,state,providerOrderId,providerDealId,providerStatus,errorCode};
  }
 });
}
