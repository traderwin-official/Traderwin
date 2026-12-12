import test from "node:test";
import assert from "node:assert/strict";
import {evaluateBrokerCapability,normalizeBrokerApprovalRecord} from "../lib/broker-adapter-registry.js";

const NOW=Date.parse("2026-12-03T12:00:00.000Z");
const base={
  providerId:"sample-broker",
  apiProduct:"Official Trading API",
  status:"DEMO_ONLY",
  integrationMethod:"OFFICIAL_API",
  termsUrl:"https://broker.example/terms",
  apiDocsUrl:"https://broker.example/api",
  reviewedAt:"2026-12-01T00:00:00.000Z",
  expiresAt:"2027-01-01T00:00:00.000Z",
  automatedTradingAllowed:true,
  thirdPartyAutomationAllowed:true,
  realExecutionAllowed:false,
  accountModes:["DEMO"],
  evidenceSha256:"a".repeat(64),
  reviewedBy:"reviewer-user-id",
  jurisdictions:["KE"],
  capabilities:["PLACE_MARKET_ORDER","CANCEL_ORDER"],
  instruments:["EURUSD"],
  orderTypes:["MARKET"]
};
const request={
  approval:base, capability:"PLACE_MARKET_ORDER", accountMode:"DEMO",
  jurisdiction:"KE", instrument:"EURUSD", orderType:"MARKET", now:NOW
};

test("permits only a specifically approved DEMO capability",()=>{
  assert.equal(evaluateBrokerCapability(request).allowed,true);
});
test("fails closed when broker permission or evidence is missing",()=>{
  assert.equal(evaluateBrokerCapability({...request,approval:null}).reason,"BROKER_APPROVAL_MISSING");
  assert.equal(evaluateBrokerCapability({...request,approval:{...base,thirdPartyAutomationAllowed:false}}).reason,"BROKER_AUTOMATION_NOT_PERMITTED");
  assert.equal(evaluateBrokerCapability({...request,approval:{...base,apiDocsUrl:"http://broker.example/api"}}).reason,"BROKER_EVIDENCE_URLS_REQUIRED");
});
test("blocks expired, denied and review-required approvals",()=>{
  assert.equal(evaluateBrokerCapability({...request,approval:{...base,expiresAt:"2026-12-03T11:59:59.000Z"}}).reason,"BROKER_APPROVAL_EXPIRED");
  assert.equal(evaluateBrokerCapability({...request,approval:{...base,reviewedAt:"2026-12-03T12:00:01.000Z"}}).reason,"BROKER_APPROVAL_EXPIRED");
  assert.equal(evaluateBrokerCapability({...request,approval:{...base,status:"DENIED"}}).reason,"BROKER_DENIED");
  assert.equal(evaluateBrokerCapability({...request,approval:{...base,status:"REVIEW_REQUIRED"}}).reason,"BROKER_REVIEW_REQUIRED");
});
test("enforces jurisdiction, instrument, order type and capability allowlists",()=>{
  assert.equal(evaluateBrokerCapability({...request,jurisdiction:"US"}).reason,"BROKER_JURISDICTION_NOT_APPROVED");
  assert.equal(evaluateBrokerCapability({...request,instrument:"XAUUSD"}).reason,"BROKER_INSTRUMENT_NOT_APPROVED");
  assert.equal(evaluateBrokerCapability({...request,orderType:"LIMIT"}).reason,"BROKER_ORDER_TYPE_NOT_APPROVED");
  assert.equal(evaluateBrokerCapability({...request,capability:"MODIFY_POSITION"}).reason,"BROKER_CAPABILITY_NOT_SUPPORTED");
});
test("DEMO_ONLY approval can never authorize REAL execution",()=>{
  assert.equal(evaluateBrokerCapability({...request,accountMode:"REAL"}).reason,"BROKER_ACCOUNT_MODE_NOT_APPROVED");
  assert.equal(evaluateBrokerCapability({...request,approval:{...base,accountModes:["DEMO","REAL"]},accountMode:"REAL"}).reason,"BROKER_REAL_NOT_APPROVED");
  const realApproval={...base,status:"APPROVED",realExecutionAllowed:true,accountModes:["DEMO","REAL"]};
  assert.equal(evaluateBrokerCapability({...request,approval:realApproval,accountMode:"REAL",realExecutionAuthorized:true}).reason,"PLATFORM_REAL_RELEASE_LOCKED");
  assert.equal(evaluateBrokerCapability({...request,approval:realApproval,accountMode:"REAL",platformRealExecutionEnabled:true}).reason,"USER_REAL_AUTHORIZATION_REQUIRED");
  assert.equal(evaluateBrokerCapability({...request,approval:realApproval,accountMode:"REAL",realExecutionAuthorized:true,platformRealExecutionEnabled:true}).allowed,true);
});
test("rejects malformed account mode and non-official integration methods",()=>{
  assert.equal(evaluateBrokerCapability({...request,accountMode:"PAPER"}).reason,"ACCOUNT_MODE_INVALID");
  assert.equal(evaluateBrokerCapability({...request,approval:{...base,integrationMethod:"BROWSER_SCRAPE"}}).reason,"BROKER_METHOD_NOT_APPROVED");
  assert.equal(evaluateBrokerCapability({...request,approval:{...base,integrationMethod:"OFFICIAL_WEBSOCKET"}}).allowed,true);
});

test("normalizes persisted SQL approval rows and enforces their account-mode scope",()=>{
  const row={
    provider_id:"sample-broker",api_product:"Official Trading API",approval_status:"DEMO_ONLY",
    integration_method:"OFFICIAL_API",terms_url:"https://broker.example/terms",
    api_docs_url:"https://broker.example/api",reviewed_at:"2026-12-01T00:00:00.000Z",
    expires_at:"2027-01-01T00:00:00.000Z",evidence_sha256:"a".repeat(64),
    reviewed_by:"reviewer-user-id",automated_trading_allowed:true,
    third_party_automation_allowed:true,real_execution_allowed:false,account_modes:["DEMO"],
    jurisdiction:"KE",capabilities:["PLACE_MARKET_ORDER"],instruments:["EURUSD"],order_types:["MARKET"]
  };
  assert.equal(normalizeBrokerApprovalRecord(row).providerId,"sample-broker");
  assert.equal(evaluateBrokerCapability({...request,approval:row}).allowed,true);
  assert.equal(evaluateBrokerCapability({...request,approval:row,accountMode:"REAL"}).reason,"BROKER_ACCOUNT_MODE_NOT_APPROVED");
});
test("fails closed for missing review evidence and credential-bearing documentation URLs",()=>{
  assert.equal(evaluateBrokerCapability({...request,approval:{...base,evidenceSha256:null}}).reason,"BROKER_APPROVAL_EXPIRED");
  assert.equal(evaluateBrokerCapability({...request,approval:{...base,termsUrl:"https://user:pass@broker.example/terms"}}).reason,"BROKER_EVIDENCE_URLS_REQUIRED");
  assert.equal(evaluateBrokerCapability({...request,approval:{...base,accountModes:[]}}).reason,"BROKER_ACCOUNT_MODE_NOT_APPROVED");
});

test("broker approval alone never unlocks REAL without separate user and platform release gates",()=>{
  const realApproval={...base,status:"APPROVED",realExecutionAllowed:true,accountModes:["DEMO","REAL"]};
  assert.equal(evaluateBrokerCapability({...request,approval:realApproval,accountMode:"REAL"}).reason,"USER_REAL_AUTHORIZATION_REQUIRED");
});
