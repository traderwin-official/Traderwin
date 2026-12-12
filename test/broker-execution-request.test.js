import test from "node:test";
import assert from "node:assert/strict";
import {validateBrokerExecutionRequest} from "../lib/broker-execution-request.js";

const now=Date.parse("2026-12-03T12:00:00.000Z");
const context={userId:"user-1",accountRef:"account-1",accountMode:"DEMO",jurisdiction:"KE"};
const base={
 requestId:"request-1",idempotencyKey:"idempotency-key-0001",
 expiresAt:new Date(now+10000).toISOString(),userId:"user-1",accountRef:"account-1",
 accountMode:"DEMO",capability:"PLACE_MARKET_ORDER",instrument:"EURUSD",
 orderType:"MARKET",expectedPrice:1.1,side:"BUY",volume:0.1,clientOrderRef:"yt-123",
 strategyDecisionId:"decision-123",stopLoss:1.09,takeProfit:1.12
};
test("accepts a fully scoped DEMO market order with bounded expiry and risk controls",()=>{
 assert.equal(validateBrokerExecutionRequest({capability:"PLACE_MARKET_ORDER",context,request:base,now}).valid,true);
});
test("rejects missing idempotency, expired, and excessively long-lived requests",()=>{
 assert.equal(validateBrokerExecutionRequest({capability:"PLACE_MARKET_ORDER",context,request:{...base,idempotencyKey:"short"},now}).reason,"BROKER_IDEMPOTENCY_REQUIRED");
 assert.equal(validateBrokerExecutionRequest({capability:"PLACE_MARKET_ORDER",context,request:{...base,expiresAt:new Date(now-1).toISOString()},now}).reason,"BROKER_REQUEST_EXPIRED_OR_INVALID");
 assert.equal(validateBrokerExecutionRequest({capability:"PLACE_MARKET_ORDER",context,request:{...base,expiresAt:new Date(now+31000).toISOString()},now}).reason,"BROKER_REQUEST_EXPIRED_OR_INVALID");
});
test("rejects account substitution, capability substitution and malformed trade risk",()=>{
 assert.equal(validateBrokerExecutionRequest({capability:"PLACE_MARKET_ORDER",context,request:{...base,accountRef:"other-account"},now}).reason,"BROKER_REQUEST_ACCOUNT_MISMATCH");
 assert.equal(validateBrokerExecutionRequest({capability:"PLACE_MARKET_ORDER",context,request:{...base,capability:"CLOSE_POSITION"},now}).reason,"BROKER_REQUEST_CAPABILITY_MISMATCH");
 assert.equal(validateBrokerExecutionRequest({capability:"PLACE_MARKET_ORDER",context,request:{...base,stopLoss:undefined},now}).reason,"BROKER_STOP_LOSS_REQUIRED");
 assert.equal(validateBrokerExecutionRequest({capability:"PLACE_MARKET_ORDER",context,request:{...base,volume:0},now}).reason,"BROKER_ORDER_PARAMETERS_INVALID");
 assert.equal(validateBrokerExecutionRequest({capability:"PLACE_MARKET_ORDER",context,request:{...base,stopLoss:1.2},now}).reason,"BROKER_BRACKET_DIRECTION_INVALID");
});
test("requires exact position or order reference for mutations",()=>{
 assert.equal(validateBrokerExecutionRequest({capability:"MODIFY_POSITION",context,request:{...base,capability:"MODIFY_POSITION"},now}).reason,"BROKER_POSITION_REFERENCE_REQUIRED");
 assert.equal(validateBrokerExecutionRequest({capability:"CANCEL_ORDER",context,request:{...base,capability:"CANCEL_ORDER"},now}).reason,"BROKER_ORDER_REFERENCE_REQUIRED");
 assert.equal(validateBrokerExecutionRequest({capability:"CLOSE_POSITION",context,request:{...base,capability:"CLOSE_POSITION"},now}).reason,"BROKER_POSITION_REFERENCE_REQUIRED");
});
test("read-only quote requests are still account-bound and time-limited",()=>{
 const request={...base,capability:"GET_QUOTE"};
 delete request.side;delete request.volume;delete request.stopLoss;delete request.takeProfit;
 assert.equal(validateBrokerExecutionRequest({capability:"GET_QUOTE",context,request,now}).valid,true);
 assert.equal(validateBrokerExecutionRequest({capability:"GET_QUOTE",context:{...context,userId:"other"},request,now}).reason,"BROKER_REQUEST_ACCOUNT_MISMATCH");
});

test("supports only correctly shaped broker stop and stop-limit requests",()=>{
 const stop={...base,capability:"PLACE_STOP_ORDER",orderType:"STOP",stopPrice:1.11,expectedPrice:undefined};
 assert.equal(validateBrokerExecutionRequest({capability:"PLACE_STOP_ORDER",context,request:stop,now}).valid,true);
 const stopLimit={...base,capability:"PLACE_STOP_LIMIT_ORDER",orderType:"STOP_LIMIT",stopPrice:1.11,limitPrice:1.115,expectedPrice:undefined};
 assert.equal(validateBrokerExecutionRequest({capability:"PLACE_STOP_LIMIT_ORDER",context,request:stopLimit,now}).valid,true);
 assert.equal(validateBrokerExecutionRequest({capability:"PLACE_STOP_ORDER",context,request:{...stop,stopPrice:undefined},now}).reason,"BROKER_STOP_PRICE_REQUIRED");
 assert.equal(validateBrokerExecutionRequest({capability:"PLACE_STOP_LIMIT_ORDER",context,request:{...stopLimit,limitPrice:undefined},now}).reason,"BROKER_STOP_LIMIT_PRICES_REQUIRED");
});
