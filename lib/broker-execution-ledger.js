import {createHash} from "node:crypto";
import {isApprovedBrokerAdapter} from "./broker-approved-adapter.js";
import {validateBrokerExecutionRequest} from "./broker-execution-request.js";
import {verifyMt5BrokerExecutionEvidence} from "./mt5-broker-execution-evidence.js";

function canonical(value) {
 if(Array.isArray(value))return value.map(canonical);
 if(value&&typeof value==="object")return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
 return value;
}
function sha256(value) {
 return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}
function requestIdentityHash(capability, context, request) {
 // requestId and expiresAt are dispatch-envelope metadata, not economic intent.
 // A safe retry may mint a fresh envelope while retaining the same stable
 // idempotency key and exact order parameters. Hashing these volatile fields
 // would turn a legitimate retry into a false idempotency conflict.
 const stableRequest = { ...request };
 delete stableRequest.requestId;
 delete stableRequest.expiresAt;
 return sha256({ capability, context, request: stableRequest });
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
      !context?.userId||!context?.accountRef||context.accountMode!=="DEMO"||!request?.requestId||!request?.idempotencyKey) {
    throw new TypeError("A complete broker mutation identity is required.");
   }
   const clockValue=now();
   const nowMs=clockValue instanceof Date?clockValue.getTime():NaN;
   const validation=validateBrokerExecutionRequest({capability,context,request,now:nowMs});
   if(!validation.valid)throw new TypeError("BROKER_EXECUTION_REQUEST_INVALID:"+validation.reason);
   const requestHash=requestIdentityHash(capability,context,request);
   const record={
    provider_id:approvedAdapter.providerId,api_product:approvedAdapter.apiProduct,user_id:context.userId,
    account_ref:context.accountRef,account_mode:context.accountMode,capability,
    request_id:request.requestId,idempotency_key:request.idempotencyKey,
    request_sha256:requestHash,request_payload:request,state:"DISPATCHING",updated_at:now().toISOString()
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
  },
  async reconcile({context,request,evidence,snapshot,botMagicNumber}={}) {
   if(!context?.userId||!context?.accountRef||context.accountMode!=="DEMO"||
      !request?.requestId||!request?.idempotencyKey||!Number.isSafeInteger(botMagicNumber)||botMagicNumber<=0) {
    throw new TypeError("A complete DEMO execution reconciliation scope is required.");
   }
   const requestHash=requestIdentityHash("PLACE_MARKET_ORDER",context,request);
   const found=await db.from("broker_execution_requests")
    .select("id,user_id,account_mode,capability,request_sha256,request_payload,state,provider_order_id,provider_deal_id,provider_status,reconciliation_evidence_sha256,cumulative_filled_volume,cumulative_fill_value,cumulative_deal_tickets,partial_reconciliation_evidence_sha256")
    .eq("provider_id",approvedAdapter.providerId).eq("api_product",approvedAdapter.apiProduct)
    .eq("account_ref",context.accountRef).eq("idempotency_key",request.idempotencyKey).maybeSingle();
   if(found.error||!found.data)throw new Error("BROKER_EXECUTION_RECONCILIATION_LOOKUP_FAILED");
   const row=found.data;
   if(row.user_id!==context.userId||row.account_mode!=="DEMO"||
      row.capability!=="PLACE_MARKET_ORDER"||row.request_sha256!==requestHash||
      requestIdentityHash("PLACE_MARKET_ORDER",context,row.request_payload)!==requestHash) {
    throw new Error("BROKER_EXECUTION_RECONCILIATION_IDENTITY_MISMATCH");
   }
   if(!["DISPATCHING","SUBMITTED","UNKNOWN","PARTIALLY_RECONCILED","RECONCILED"].includes(row.state)) {
    throw new Error("BROKER_EXECUTION_STATE_NOT_RECONCILABLE");
   }
   const intent={
    symbol:request.instrument,direction:request.side,requestedVolume:request.volume,
    expectedPrice:request.expectedPrice,stopLoss:request.stopLoss,takeProfit:request.takeProfit
   };
   verifyMt5BrokerExecutionEvidence({
    accountRef:context.accountRef,commandType:"PLACE_MARKET_ORDER",evidence,intent,
    snapshot,botMagicNumber,nowMs:now().getTime()
   });
   const dealIds=evidence.brokerDealTickets.map(String).sort();
   const brokerDeals=dealIds.map(ticket=>snapshot.recentDeals.find(deal=>String(deal.ticket)===ticket));
   const cumulativeFilledVolume=brokerDeals.reduce((sum,deal)=>sum+deal.volume,0);
   const cumulativeFillValue=brokerDeals.reduce((sum,deal)=>sum+deal.volume*deal.price,0);
   const previousVolume=Number(row.cumulative_filled_volume||0);
   const previousValue=Number(row.cumulative_fill_value||0);
   const previousTickets=Array.isArray(row.cumulative_deal_tickets)?row.cumulative_deal_tickets.map(String):[];
   const volumeTolerance=Math.max(1e-8,request.volume*1e-8);
   if(cumulativeFilledVolume < previousVolume-volumeTolerance ||
      cumulativeFillValue < previousValue-1e-8 ||
      previousTickets.some(ticket=>!dealIds.includes(ticket))) {
    throw new Error("BROKER_CUMULATIVE_FILL_EVIDENCE_REGRESSION");
   }
   const stableEvidence={...evidence,brokerDealTickets:dealIds};
   // Snapshot timestamps and unrelated positions are excluded: only verified
   // cumulative fill facts determine whether a replay is identical.
   const evidenceHash=sha256({evidence:stableEvidence,brokerDeals});
   const fullyFilled=cumulativeFilledVolume >= request.volume-volumeTolerance;
   if(!fullyFilled && row.state==="PARTIALLY_RECONCILED" &&
      row.partial_reconciliation_evidence_sha256===evidenceHash &&
      Math.abs(previousVolume-cumulativeFilledVolume)<=volumeTolerance) {
    return {id:row.id,state:row.state,providerOrderId:row.provider_order_id,
     providerDealId:row.provider_deal_id,providerStatus:row.provider_status,duplicate:true,
     cumulativeFilledVolume:previousVolume,remainingVolume:Math.max(0,request.volume-previousVolume)};
   }
   if(!fullyFilled && Math.abs(previousVolume-cumulativeFilledVolume)<=volumeTolerance) {
    throw new Error("BROKER_CUMULATIVE_FILL_EVIDENCE_CONFLICT");
   }
   if(!fullyFilled) {
    const update=await db.from("broker_execution_requests").update({
     state:"PARTIALLY_RECONCILED",provider_order_id:String(evidence.brokerOrderId),
     provider_deal_id:dealIds.join(","),provider_status:"PARTIALLY_FILLED",
     cumulative_filled_volume:cumulativeFilledVolume,cumulative_fill_value:cumulativeFillValue,
     cumulative_deal_tickets:dealIds,partial_reconciliation_evidence_sha256:evidenceHash,
     partial_reconciled_at:now().toISOString(),error_code:null,updated_at:now().toISOString()
    }).eq("id",row.id).eq("state",row.state)
     // Compare-and-set the cumulative watermark: concurrent reconciliations
     // based on the same broker snapshot cannot overwrite one another.
     .eq("cumulative_filled_volume",previousVolume)
     .eq("cumulative_fill_value",previousValue)
     .select("id,state,provider_order_id,provider_deal_id,provider_status,cumulative_filled_volume").maybeSingle();
    if(update.error||!update.data)throw new Error("BROKER_PARTIAL_RECONCILIATION_UPDATE_FAILED");
    return {id:update.data.id,state:update.data.state,providerOrderId:update.data.provider_order_id,
     providerDealId:update.data.provider_deal_id,providerStatus:update.data.provider_status,
     cumulativeFilledVolume:Number(update.data.cumulative_filled_volume),remainingVolume:Math.max(0,request.volume-cumulativeFilledVolume),duplicate:false};
   }
   const providerStatus="FILLED";
   if(row.state==="RECONCILED") {
    if(row.reconciliation_evidence_sha256!==evidenceHash || row.provider_status!==providerStatus ||
       row.provider_order_id!==String(evidence.brokerOrderId) || row.provider_deal_id!==dealIds.join(",")) {
     throw new Error("BROKER_EXECUTION_RECONCILED_EVIDENCE_CONFLICT");
    }
    return {id:row.id,state:row.state,providerOrderId:row.provider_order_id,
     providerDealId:row.provider_deal_id,providerStatus:row.provider_status,duplicate:true};
   }
   const update=await db.from("broker_execution_requests").update({
    state:"RECONCILED",provider_order_id:String(evidence.brokerOrderId),
    provider_deal_id:dealIds.join(","),provider_status:providerStatus,
    cumulative_filled_volume:cumulativeFilledVolume,cumulative_fill_value:cumulativeFillValue,
    cumulative_deal_tickets:dealIds,reconciliation_evidence_sha256:evidenceHash,
    reconciled_at:now().toISOString(),error_code:null,updated_at:now().toISOString()
   }).eq("id",row.id).eq("state",row.state)
    // The final transition also competes against the exact watermark it read.
    .eq("cumulative_filled_volume",previousVolume)
    .eq("cumulative_fill_value",previousValue)
    .select("id,state,provider_order_id,provider_deal_id,provider_status").maybeSingle();
   if(update.error||!update.data)throw new Error("BROKER_EXECUTION_RECONCILIATION_UPDATE_FAILED");
   return {
    id:update.data.id,state:update.data.state,providerOrderId:update.data.provider_order_id,
    providerDealId:update.data.provider_deal_id,providerStatus:update.data.provider_status,duplicate:false
   };
  }
 });
}
