const finite = value => typeof value === "number" && Number.isFinite(value);
const validText = value => typeof value === "string" && value.trim().length > 0;
const MUTATING = new Set(["PLACE_MARKET_ORDER","PLACE_LIMIT_ORDER","PLACE_STOP_ORDER","PLACE_STOP_LIMIT_ORDER","MODIFY_POSITION","CANCEL_ORDER","CLOSE_POSITION"]);
const KNOWN = new Set([
 "GET_ACCOUNT","GET_POSITIONS","GET_ORDERS","GET_QUOTE","GET_INSTRUMENT_SPECIFICATION",
 "PLACE_MARKET_ORDER","PLACE_LIMIT_ORDER","PLACE_STOP_ORDER","PLACE_STOP_LIMIT_ORDER","MODIFY_POSITION","CANCEL_ORDER","CLOSE_POSITION"
]);

/**
 * Validate a single normalized broker request before a provider adapter sees it.
 * This checks request integrity; broker permissions are checked separately.
 */
export function validateBrokerExecutionRequest({capability,context,request,now=Date.now(),maxRequestLifetimeMs=30000}={}) {
 const deny=reason=>({valid:false,reason});
 if(!KNOWN.has(capability))return deny("BROKER_CAPABILITY_UNKNOWN");
 if(!context||!validText(context.userId)||!validText(context.accountRef)||
    !["DEMO","REAL"].includes(context.accountMode)||
    !/^[A-Z]{2}(-[A-Z0-9]{1,8})?$/.test(context.jurisdiction||""))return deny("BROKER_ACCOUNT_SCOPE_INVALID");
 if(!request||typeof request!=="object"||Array.isArray(request))return deny("BROKER_REQUEST_INVALID");
 if(!validText(request.requestId)||request.requestId.length>128||
    !validText(request.idempotencyKey)||request.idempotencyKey.length<16||
    request.idempotencyKey.length>128||!/^[A-Za-z0-9._:-]+$/.test(request.idempotencyKey)) {
   return deny("BROKER_IDEMPOTENCY_REQUIRED");
 }
 const expires=Date.parse(request.expiresAt);
 if(!finite(now)||!finite(maxRequestLifetimeMs)||maxRequestLifetimeMs<=0||
    !Number.isFinite(expires)||expires<=now||expires>now+maxRequestLifetimeMs) {
   return deny("BROKER_REQUEST_EXPIRED_OR_INVALID");
 }
 if(request.userId!==context.userId||request.accountRef!==context.accountRef||
    request.accountMode!==context.accountMode) return deny("BROKER_REQUEST_ACCOUNT_MISMATCH");
 if(request.capability!==capability)return deny("BROKER_REQUEST_CAPABILITY_MISMATCH");
 if(capability==="GET_QUOTE"||capability==="GET_INSTRUMENT_SPECIFICATION"||
    capability==="PLACE_MARKET_ORDER"||capability==="PLACE_LIMIT_ORDER"||
    capability==="PLACE_STOP_ORDER"||capability==="PLACE_STOP_LIMIT_ORDER"||capability==="MODIFY_POSITION"||capability==="CANCEL_ORDER"||capability==="CLOSE_POSITION") {
   if(!validText(request.instrument))return deny("BROKER_INSTRUMENT_REQUIRED");
 }
 if(capability==="PLACE_MARKET_ORDER"||capability==="PLACE_LIMIT_ORDER"||
    capability==="PLACE_STOP_ORDER"||capability==="PLACE_STOP_LIMIT_ORDER") {
   if(!["BUY","SELL"].includes(request.side)||!finite(request.volume)||request.volume<=0||
      request.orderType!==({PLACE_MARKET_ORDER:"MARKET",PLACE_LIMIT_ORDER:"LIMIT",PLACE_STOP_ORDER:"STOP",PLACE_STOP_LIMIT_ORDER:"STOP_LIMIT"}[capability]))return deny("BROKER_ORDER_PARAMETERS_INVALID");
   if(!validText(request.clientOrderRef)||request.clientOrderRef.length>128||
      !validText(request.strategyDecisionId)||request.strategyDecisionId.length>128) {
     return deny("BROKER_ORDER_TRACE_REQUIRED");
   }
   if(request.stopLoss!==undefined&&(!finite(request.stopLoss)||request.stopLoss<=0))return deny("BROKER_STOP_LOSS_INVALID");
   if(request.takeProfit!==undefined&&(!finite(request.takeProfit)||request.takeProfit<=0))return deny("BROKER_TAKE_PROFIT_INVALID");
   if(request.stopLoss===undefined)return deny("BROKER_STOP_LOSS_REQUIRED");
   if(request.takeProfit===undefined)return deny("BROKER_TAKE_PROFIT_REQUIRED");
   if(capability==="PLACE_STOP_ORDER"&&(!finite(request.stopPrice)||request.stopPrice<=0))return deny("BROKER_STOP_PRICE_REQUIRED");
   if(capability==="PLACE_STOP_LIMIT_ORDER"&&(!finite(request.stopPrice)||request.stopPrice<=0||!finite(request.limitPrice)||request.limitPrice<=0))return deny("BROKER_STOP_LIMIT_PRICES_REQUIRED");
   const referencePrice=capability==="PLACE_LIMIT_ORDER"?request.limitPrice:
    capability==="PLACE_STOP_ORDER"?request.stopPrice:
    capability==="PLACE_STOP_LIMIT_ORDER"?request.limitPrice:request.expectedPrice;
   if(!finite(referencePrice)||referencePrice<=0)return deny("BROKER_REFERENCE_PRICE_REQUIRED");
   if(request.side==="BUY" ? !(request.stopLoss<referencePrice&&request.takeProfit>referencePrice)
      : !(request.stopLoss>referencePrice&&request.takeProfit<referencePrice))return deny("BROKER_BRACKET_DIRECTION_INVALID");
   if(capability==="PLACE_LIMIT_ORDER"&&(!finite(request.limitPrice)||request.limitPrice<=0))return deny("BROKER_LIMIT_PRICE_REQUIRED");
 }
 if(capability==="MODIFY_POSITION") {
   if(!validText(request.providerPositionId))return deny("BROKER_POSITION_REFERENCE_REQUIRED");
   if(request.stopLoss===undefined&&request.takeProfit===undefined)return deny("BROKER_POSITION_MODIFICATION_EMPTY");
   if(request.stopLoss!==undefined&&(!finite(request.stopLoss)||request.stopLoss<=0))return deny("BROKER_STOP_LOSS_INVALID");
   if(request.takeProfit!==undefined&&(!finite(request.takeProfit)||request.takeProfit<=0))return deny("BROKER_TAKE_PROFIT_INVALID");
 }
 if(capability==="CLOSE_POSITION"&&!validText(request.providerPositionId))return deny("BROKER_POSITION_REFERENCE_REQUIRED");
 if(capability==="CANCEL_ORDER"&&!validText(request.providerOrderId))return deny("BROKER_ORDER_REFERENCE_REQUIRED");
 return {valid:true,mutating:MUTATING.has(capability),expiresAt:new Date(expires).toISOString()};
}
