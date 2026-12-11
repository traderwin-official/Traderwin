import {validateBrokerExecutionAdapter,validateBrokerCapabilityDiscovery} from "./broker-execution-adapter-contract.js";
import {evaluateBrokerCapability,normalizeBrokerApprovalRecord} from "./broker-adapter-registry.js";
import {validateBrokerExecutionRequest} from "./broker-execution-request.js";

const APPROVED_ADAPTERS = new WeakSet();

const OPERATIONS = Object.freeze({
  GET_ACCOUNT: {method:"getAccount", needsInstrument:false, needsOrderType:false},
  GET_POSITIONS: {method:"getPositions", needsInstrument:false, needsOrderType:false},
  GET_ORDERS: {method:"getOrders", needsInstrument:false, needsOrderType:false},
  GET_QUOTE: {method:"getQuote", needsInstrument:true, needsOrderType:false},
  GET_INSTRUMENT_SPECIFICATION: {method:"getInstrumentSpecification", needsInstrument:true, needsOrderType:false},
  PLACE_MARKET_ORDER: {method:"placeOrder", needsInstrument:true, needsOrderType:true},
  PLACE_LIMIT_ORDER: {method:"placeOrder", needsInstrument:true, needsOrderType:true},
  PLACE_STOP_ORDER: {method:"placeOrder", needsInstrument:true, needsOrderType:true},
  PLACE_STOP_LIMIT_ORDER: {method:"placeOrder", needsInstrument:true, needsOrderType:true},
  MODIFY_POSITION: {method:"modifyPosition", needsInstrument:true, needsOrderType:false},
  CANCEL_ORDER: {method:"cancelOrder", needsInstrument:true, needsOrderType:false},
  CLOSE_POSITION: {method:"closePosition", needsInstrument:true, needsOrderType:false}
});

/**
 * Server-only capability dispatcher. The approvalLoader MUST query the
 * service-role-only broker_provider_approvals table. Never pass browser-
 * supplied approval objects or expose the raw adapter to client code.
 */
export function createApprovedBrokerAdapter({adapter,approvalLoader,now=()=>Date.now(),realExecutionGate=async()=>false,userRealAuthorizationGate=async()=>false,maxRequestLifetimeMs=30000}={}) {
  const validation=validateBrokerExecutionAdapter(adapter);
  if (!validation.valid) throw new TypeError("Broker execution adapter is invalid: "+validation.errors.join(", "));
  if (typeof approvalLoader!=="function" || typeof now!=="function" || typeof realExecutionGate!=="function" || typeof userRealAuthorizationGate!=="function" ||
      !Number.isSafeInteger(maxRequestLifetimeMs) || maxRequestLifetimeMs<=0) {
    throw new TypeError("A trusted broker approval loader and clock are required.");
  }

  async function invoke(capability,context,request) {
    const operation=OPERATIONS[capability];
    if (!operation || !validation.capabilities.includes(capability)) {
      throw new Error("BROKER_CAPABILITY_UNAVAILABLE");
    }
    if (!context || !["DEMO","REAL"].includes(context.accountMode) ||
        typeof context.jurisdiction!=="string" || !context.jurisdiction.trim() ||
        (operation.needsInstrument && (typeof context.instrument!=="string" || !context.instrument.trim())) ||
        (operation.needsOrderType && (typeof context.orderType!=="string" || !context.orderType.trim()))) {
      throw new TypeError("BROKER_EXECUTION_SCOPE_INCOMPLETE");
    }
    const requestCheck=validateBrokerExecutionRequest({capability,context,request,now:now(),maxRequestLifetimeMs});
    if (!requestCheck.valid) {
      const error=new Error(requestCheck.reason);
      error.code=requestCheck.reason;
      throw error;
    }
    if (context.accountMode==="REAL" && await realExecutionGate({providerId:validation.identity.providerId,
        apiProduct:validation.identity.apiProduct,userId:context.userId,accountRef:context.accountRef,
        jurisdiction:context.jurisdiction,capability,request})!==true) {
      const error=new Error("PLATFORM_REAL_EXECUTION_LOCKED");
      error.code="PLATFORM_REAL_EXECUTION_LOCKED";
      throw error;
    }
    if (context.accountMode==="REAL" && await userRealAuthorizationGate({userId:context.userId,accountRef:context.accountRef,
        providerId:validation.identity.providerId,apiProduct:validation.identity.apiProduct})!==true) {
      const error=new Error("USER_REAL_AUTHORIZATION_REQUIRED");
      error.code="USER_REAL_AUTHORIZATION_REQUIRED";
      throw error;
    }
    const approval=await approvalLoader({
      providerId:validation.identity.providerId,
      apiProduct:validation.identity.apiProduct,
      jurisdiction:context.jurisdiction
    });
    const normalizedApproval=normalizeBrokerApprovalRecord(approval);
    if (approval && (!normalizedApproval || normalizedApproval.providerId !== validation.identity.providerId ||
        normalizedApproval.apiProduct !== validation.identity.apiProduct ||
        !Array.isArray(normalizedApproval.jurisdictions) ||
        !normalizedApproval.jurisdictions.includes(context.jurisdiction))) {
      const error=new Error("BROKER_APPROVAL_IDENTITY_MISMATCH");
      error.code="BROKER_APPROVAL_IDENTITY_MISMATCH";
      throw error;
    }
    const result=evaluateBrokerCapability({
      approval,
      capability,
      accountMode:context.accountMode,
      jurisdiction:context.jurisdiction,
      instrument:operation.needsInstrument ? request.instrument : null,
      orderType:operation.needsOrderType ? request.orderType : null,
      now:now()
    });
    if (!result.allowed) {
      const error=new Error(result.reason);
      error.code=result.reason;
      throw error;
    }
    let discovery;
    try {
      discovery=await adapter.discoverCapabilities({
        userId:context.userId,accountRef:context.accountRef,accountMode:context.accountMode,
        jurisdiction:context.jurisdiction,instrument:request.instrument||null,
        orderType:request.orderType||null
      });
    } catch {
      const error=new Error("BROKER_CAPABILITY_DISCOVERY_FAILED");
      error.code="BROKER_CAPABILITY_DISCOVERY_FAILED";
      throw error;
    }
    const discovered=validateBrokerCapabilityDiscovery(discovery,validation.capabilities,{
      accountMode:context.accountMode,instrument:operation.needsInstrument?request.instrument:null,
      orderType:operation.needsOrderType?request.orderType:null
    });
    if(!discovered.valid||!discovered.capabilities.includes(capability)) {
      const code=discovered.valid?"BROKER_RUNTIME_CAPABILITY_UNAVAILABLE":discovered.reason;
      const error=new Error(code);error.code=code;throw error;
    }
    const method=adapter[operation.method];
    if (typeof method!=="function") throw new Error("BROKER_ADAPTER_METHOD_UNAVAILABLE");
    return method.call(adapter,Object.freeze({
      userId:context.userId,accountRef:context.accountRef,accountMode:context.accountMode,
      jurisdiction:context.jurisdiction,capability,...request
    }));
  }

  const approvedAdapter=Object.freeze({
    providerId:validation.identity.providerId,
    apiProduct:validation.identity.apiProduct,
    integrationMethod:validation.identity.integrationMethod,
    version:validation.identity.version,
    capabilities:Object.freeze(validation.capabilities.filter(key=>OPERATIONS[key])),
    invoke
  });
  APPROVED_ADAPTERS.add(approvedAdapter);
  return approvedAdapter;
}

export function isApprovedBrokerAdapter(adapter) {
  return !!adapter && APPROVED_ADAPTERS.has(adapter);
}

/**
 * Build the approval lookup used by createApprovedBrokerAdapter. Supply only
 * a server-side Supabase client created with the service-role key; never a
 * browser client. Missing records return null and therefore fail closed.
 */
export function createBrokerApprovalLoader({db}={}) {
  if (!db || typeof db.from!=="function") {
    throw new TypeError("A server-side Supabase client is required for broker approval lookup.");
  }
  return async ({providerId,apiProduct,jurisdiction}={}) => {
    if (typeof providerId!=="string" || typeof apiProduct!=="string" ||
        typeof jurisdiction!=="string") {
      throw new TypeError("A complete broker approval lookup scope is required.");
    }
    const {data,error}=await db.from("broker_provider_approvals")
      .select("*")
      .eq("provider_id",providerId)
      .eq("api_product",apiProduct)
      .eq("jurisdiction",jurisdiction)
      .maybeSingle();
    if (error) throw new Error("BROKER_APPROVAL_LOOKUP_FAILED");
    return data || null;
  };
}
