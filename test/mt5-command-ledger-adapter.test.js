import test from "node:test";
import assert from "node:assert/strict";
import { createMt5PrepareEnvelope } from "../lib/mt5-command-envelope.js";
import { reserveMt5CommandSequence, persistMt5PrepareEnvelope } from "../lib/mt5-command-ledger-adapter.js";

const secret = "unit-test-secret-for-the-account-bound-mt5-ledger-adapter";
const now = "2026-11-29T19:00:00.000Z";
const terminal = {accountMode:"DEMO",accountRef:"mt5-demo-1",login:123456,server:"Broker-Demo"};
const envelope = () => createMt5PrepareEnvelope({
  commandId:"6f6f2d2a-6d21-4a65-9f7d-2f9b9d7d0003",idempotencyKey:"ytfx:demo:adapter:1",
  accountMode:"DEMO",accountRef:"mt5-demo-1",login:123456,server:"Broker-Demo",
  sequence:7,createdAt:now,expiresAt:"2026-11-29T19:01:00.000Z",
  payload:{broker:"MT5",accountMode:"DEMO",accountRef:"mt5-demo-1",executionAuthorized:false},
  secret
});

test("reserves a monotonic account-scoped sequence for DEMO and REAL", async () => {
  const calls=[];
  const db={rpc:async(name,args)=>{calls.push({name,args});return {data:7,error:null};}};
  assert.equal(await reserveMt5CommandSequence({db,accountMode:"DEMO",accountRef:"mt5-demo-1"}),7);
  assert.equal(await reserveMt5CommandSequence({db,accountMode:"REAL",accountRef:"mt5-real-1"}),7);
  assert.equal(calls[0].args.p_account_mode,"DEMO");
  assert.equal(calls[1].args.p_account_mode,"REAL");
  await assert.rejects(()=>reserveMt5CommandSequence({db,accountMode:"PAPER",accountRef:"x"}),/DEMO or REAL/);
});

test("persists only an exact signed PREPARE envelope and validates the returned row", async () => {
  const e=envelope();
  let call;
  const db={rpc:async(name,args)=>{
    call={name,args};
    return {data:{
      command_id:e.commandId,account_mode:e.accountMode,account_ref:e.accountRef,
      login:e.login,broker_server:e.server,sequence:e.sequence,
      idempotency_key:e.idempotencyKey,payload_digest:e.payloadDigest,
      payload_signature:e.signature,status:"PREPARED",execution_authorized:false,
      expires_at:e.expiresAt
    },error:null};
  }};
  const result=await persistMt5PrepareEnvelope({db,envelope:e,secret,terminal,now});
  assert.equal(call.name,"traderwin_prepare_mt5_command");
  assert.equal(call.args.p_payload.action,"PREPARE");
  assert.equal(result.status,"PREPARED");
  assert.equal(result.executionAuthorized,false);
});

test("rejects cross-account envelopes and never accepts an executable row", async () => {
  const e=envelope();
  const db={rpc:async()=>({data:{
    command_id:e.commandId,account_mode:"REAL",account_ref:e.accountRef,
    login:e.login,broker_server:e.server,sequence:e.sequence,
    idempotency_key:e.idempotencyKey,payload_digest:e.payloadDigest,
    payload_signature:e.signature,status:"PREPARED",execution_authorized:false,
    expires_at:e.expiresAt
  },error:null})};
  await assert.rejects(()=>persistMt5PrepareEnvelope({
    db,envelope:e,secret,terminal:{...terminal,accountMode:"REAL"},now
  }),/mismatch/);
  await assert.rejects(()=>persistMt5PrepareEnvelope({
    db,envelope:e,secret,terminal,now
  }),/did not confirm/);
});

test("persists REAL preparation through the same adapter without granting execution", async () => {
  const realSecret = "unit-test-real-account-secret-is-isolated-from-demo";
  const realTerminal = {accountMode:"REAL",accountRef:"mt5-real-1",login:987654,server:"Broker-Live"};
  const realEnvelope = createMt5PrepareEnvelope({
    commandId:"8f8f2d2a-8d21-4a65-9f7d-2f9b9d7d0002",
    idempotencyKey:"ytfx:real:adapter:1",accountMode:"REAL",
    accountRef:"mt5-real-1",login:987654,server:"Broker-Live",sequence:4,
    createdAt:now,expiresAt:"2026-11-29T19:01:00.000Z",
    payload:{broker:"MT5",accountMode:"REAL",accountRef:"mt5-real-1",executionAuthorized:false},
    secret:realSecret
  });
  const db={rpc:async(name,args)=>({data:{
    command_id:realEnvelope.commandId,account_mode:"REAL",account_ref:"mt5-real-1",
    login:987654,broker_server:"Broker-Live",sequence:4,
    idempotency_key:realEnvelope.idempotencyKey,payload_digest:realEnvelope.payloadDigest,
    payload_signature:realEnvelope.signature,status:"PREPARED",execution_authorized:false,
    expires_at:realEnvelope.expiresAt
  },error:null})};
  const result=await persistMt5PrepareEnvelope({
    db,envelope:realEnvelope,secret:realSecret,terminal:realTerminal,now
  });
  assert.equal(result.accountMode,"REAL");
  assert.equal(result.status,"PREPARED");
  assert.equal(result.executionAuthorized,false);
});
