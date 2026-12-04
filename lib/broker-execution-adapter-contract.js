const METHODS = new Set(["OFFICIAL_API","OFFICIAL_WEBSOCKET","OFFICIAL_SDK","MT5_EA","FIX"]);
const CAPABILITY_METHODS = Object.freeze({
  GET_ACCOUNT: "getAccount",
  GET_POSITIONS: "getPositions",
  GET_ORDERS: "getOrders",
  GET_QUOTE: "getQuote",
  GET_INSTRUMENT_SPECIFICATION: "getInstrumentSpecification",
  PLACE_MARKET_ORDER: "placeOrder",
  PLACE_LIMIT_ORDER: "placeOrder",
  PLACE_STOP_ORDER: "placeOrder",
  PLACE_STOP_LIMIT_ORDER: "placeOrder",
  MODIFY_POSITION: "modifyPosition",
  CANCEL_ORDER: "cancelOrder",
  CLOSE_POSITION: "closePosition"
});
const BASE_METHODS = Object.freeze(["authorize", "normalizeError", "discoverCapabilities"]);
const OPTIONAL_METHODS = Object.freeze([
  "refreshAuthorization", "revokeAuthorization", "getAccount", "getPositions", "getOrders",
  "getQuote", "getInstrumentSpecification", "placeOrder",
  "modifyPosition", "cancelOrder", "closePosition"
]);
const validId = value => typeof value === "string" && /^[a-z0-9][a-z0-9._-]{1,79}$/.test(value);
const uniqueStrings = value => Array.isArray(value) &&
  value.every(item => typeof item === "string" && item.length > 0 && item.length <= 80) &&
  new Set(value).size === value.length;

/** Validate a provider execution adapter before trusted server registration. */
export function validateBrokerExecutionAdapter(adapter) {
  const errors = [];
  if (!adapter || typeof adapter !== "object" || Array.isArray(adapter)) {
    return { valid: false, errors: ["ADAPTER_OBJECT_REQUIRED"] };
  }
  if (!validId(adapter.providerId)) errors.push("PROVIDER_ID_INVALID");
  if (typeof adapter.apiProduct !== "string" ||
      adapter.apiProduct.trim().length < 2 || adapter.apiProduct.length > 120) {
    errors.push("API_PRODUCT_INVALID");
  }
  if (!METHODS.has(adapter.integrationMethod)) errors.push("INTEGRATION_METHOD_UNSUPPORTED");
  if (typeof adapter.version !== "string" ||
      !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?$/.test(adapter.version)) {
    errors.push("ADAPTER_VERSION_INVALID");
  }
  if (!uniqueStrings(adapter.capabilities)) {
    errors.push("CAPABILITIES_INVALID");
  } else {
    for (const capability of adapter.capabilities) {
      const method = CAPABILITY_METHODS[capability];
      if (!method) errors.push("CAPABILITY_UNRECOGNIZED:" + capability);
      else if (typeof adapter[method] !== "function") errors.push("CAPABILITY_METHOD_MISSING:" + capability);
    }
  }
  for (const method of BASE_METHODS) {
    if (typeof adapter[method] !== "function") errors.push("BASE_METHOD_MISSING:" + method);
  }
  for (const method of OPTIONAL_METHODS) {
    if (adapter[method] !== undefined && typeof adapter[method] !== "function") {
      errors.push("OPTIONAL_METHOD_INVALID:" + method);
    }
  }
  return {
    valid: errors.length === 0,
    errors,
    ...(errors.length === 0 ? {
      identity: {
        providerId: adapter.providerId,
        apiProduct: adapter.apiProduct.trim(),
        integrationMethod: adapter.integrationMethod,
        version: adapter.version
      },
      capabilities: [...adapter.capabilities]
    } : {})
  };
}

export function brokerExecutionAdapterSupports(adapter, capability) {
  const validation = validateBrokerExecutionAdapter(adapter);
  return validation.valid && validation.capabilities.includes(capability);
}

/** Validate account-specific provider capabilities against the static adapter ceiling. */
export function validateBrokerCapabilityDiscovery(discovery, adapterCapabilities, scope = {}) {
 const deny=reason=>({valid:false,reason});
 if(!discovery||typeof discovery!=="object"||Array.isArray(discovery)||
    !Array.isArray(discovery.capabilities)||!uniqueStrings(discovery.capabilities)||
    !Array.isArray(adapterCapabilities))return deny("BROKER_DISCOVERY_INVALID");
 if(discovery.capabilities.some(capability=>!adapterCapabilities.includes(capability))) {
  return deny("BROKER_DISCOVERY_EXCEEDS_ADAPTER_CONTRACT");
 }
 if(!Array.isArray(discovery.accountModes)||discovery.accountModes.some(mode=>!["DEMO","REAL"].includes(mode))) {
  return deny("BROKER_DISCOVERY_ACCOUNT_MODES_INVALID");
 }
 if(scope.accountMode&&!discovery.accountModes.includes(scope.accountMode))return deny("BROKER_ACCOUNT_MODE_UNAVAILABLE");
 if(discovery.instruments!==undefined&&(!uniqueStrings(discovery.instruments)||
    (scope.instrument&&!discovery.instruments.includes(scope.instrument))))return deny("BROKER_INSTRUMENT_UNAVAILABLE");
 if(discovery.orderTypes!==undefined&&(!uniqueStrings(discovery.orderTypes)||
    (scope.orderType&&!discovery.orderTypes.includes(scope.orderType))))return deny("BROKER_ORDER_TYPE_UNAVAILABLE");
 if(discovery.rateLimitPerMinute!==undefined&&
    (!Number.isSafeInteger(discovery.rateLimitPerMinute)||discovery.rateLimitPerMinute<=0)) {
  return deny("BROKER_DISCOVERY_RATE_LIMIT_INVALID");
 }
 return {valid:true,capabilities:[...discovery.capabilities],accountModes:[...discovery.accountModes],
  instruments:discovery.instruments?[...discovery.instruments]:null,
  orderTypes:discovery.orderTypes?[...discovery.orderTypes]:null,
  rateLimitPerMinute:discovery.rateLimitPerMinute??null};
}
