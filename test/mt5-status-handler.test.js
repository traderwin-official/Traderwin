import test from "node:test";
import assert from "node:assert/strict";
import {createMt5StatusHandler} from "../handlers/mt5/status.js";

const USER_ID="00000000-0000-4000-8000-000000000076";
const NOW=Date.parse("2026-12-03T10:00:00.000Z");
function response(){
 return {headers:{},statusCode:200,body:null,setHeader(k,v){this.headers[k]=v;},
  status(code){this.statusCode=code;return this;},json(value){this.body=value;return this;}};
}
function fakeClient(rows){
 const calls=[];
 const client={
  auth:{getUser:async token=>({data:{user:token==="valid-token"?{id:USER_ID}:null},error:token==="valid-token"?null:new Error("invalid")})},
  from(table){
   const builder={filters:[],select(columns){calls.push({type:"select",table,columns});return this;},
    eq(column,value){this.filters.push([column,value]);return this;},
    order(column,options){calls.push({type:"order",column,options});return this;},
    async limit(value){calls.push({type:"limit",value,filters:this.filters});return {data:rows,error:null};}};
   return builder;
  }
 };
 return {client,calls};
}
const env={SUPABASE_URL:"https://db.example.test",SUPABASE_SERVICE_ROLE_KEY:"service-role"};
const authHeaders={authorization:"Bearer valid-token"};

test("MT5 status returns only the authenticated user's DEMO bindings and checks heartbeat freshness",async()=>{
 const rows=[
  {account_ref:"00000000-0000-4000-8000-000000000101",account_mode:"DEMO",broker_login:"12345678",broker_server:"Broker-Demo",broker_company:"Example Broker",connection_status:"CONNECTED",last_heartbeat_at:new Date(NOW-1000).toISOString(),updated_at:new Date(NOW).toISOString(),terminal_token_hash:"must-not-leak"},
  {account_ref:"00000000-0000-4000-8000-000000000102",account_mode:"DEMO",broker_login:"87654321",broker_server:"Broker-Demo-2",connection_status:"CONNECTED",last_heartbeat_at:new Date(NOW-6000).toISOString(),updated_at:new Date(NOW-1000).toISOString()},
  {account_ref:"00000000-0000-4000-8000-000000000103",account_mode:"DEMO",broker_login:"22222222",broker_server:"Broker-Demo-3",connection_status:"DISCONNECTED",last_heartbeat_at:new Date(NOW-500).toISOString(),updated_at:new Date(NOW-2000).toISOString()},
  {account_ref:"00000000-0000-4000-8000-000000000104",account_mode:"DEMO",broker_login:"33333333",broker_server:"Broker-Demo-4",connection_status:"REVOKED",last_heartbeat_at:null,updated_at:new Date(NOW-3000).toISOString()}
 ];
 const fake=fakeClient(rows);
 const handler=createMt5StatusHandler({createClientImpl:()=>fake.client,env,now:()=>NOW});
 const res=response();
 await handler({method:"GET",headers:authHeaders},res);
 assert.equal(res.statusCode,200);
 assert.equal(res.body.accountMode,"DEMO");
 assert.equal(res.body.connected,true);
 assert.equal(res.body.orderSubmissionEnabled,false);
 assert.deepEqual(res.body.accounts.map(x=>x.connectionStatus),["CONNECTED","STALE","DISCONNECTED","REVOKED"]);
 assert.deepEqual(res.body.accounts.map(x=>x.connected),[true,false,false,false]);
 assert.equal(res.body.accounts[0].brokerServer,"Broker-Demo");
 assert.equal("terminalTokenHash" in res.body.accounts[0],false);
 assert.equal(JSON.stringify(res.body).includes("must-not-leak"),false);
 assert.deepEqual(fake.calls.find(x=>x.type==="limit").filters,[["user_id",USER_ID],["account_mode","DEMO"]]);
 assert.equal(fake.calls.find(x=>x.type==="select").columns.includes("terminal_token_hash"),false);
 assert.equal(res.headers["Cache-Control"],"no-store, max-age=0");
});

test("MT5 status fails closed for future, absent and stale heartbeat timestamps",async()=>{
 const rows=[
  {account_ref:"00000000-0000-4000-8000-000000000105",broker_login:"123456",broker_server:"Broker-Demo",connection_status:"CONNECTED",last_heartbeat_at:new Date(NOW+1).toISOString()},
  {account_ref:"00000000-0000-4000-8000-000000000106",broker_login:"123457",broker_server:"Broker-Demo",connection_status:"CONNECTED",last_heartbeat_at:null},
  {account_ref:"00000000-0000-4000-8000-000000000107",broker_login:"123458",broker_server:"Broker-Demo",connection_status:"CONNECTED",last_heartbeat_at:new Date(NOW-5001).toISOString()}
 ];
 const handler=createMt5StatusHandler({createClientImpl:()=>fakeClient(rows).client,env,now:()=>NOW});
 const res=response();await handler({method:"GET",headers:authHeaders},res);
 assert.equal(res.body.connected,false);
 assert.deepEqual(res.body.accounts.map(x=>x.connectionStatus),["STALE","PENDING","STALE"]);
});

test("MT5 status requires authentication, configured storage and GET",async()=>{
 const fake=fakeClient([]);
 const handler=createMt5StatusHandler({createClientImpl:()=>fake.client,env,now:()=>NOW});
 const unauth=response();await handler({method:"GET",headers:{}},unauth);assert.equal(unauth.statusCode,401);
 const method=response();await handler({method:"POST",headers:authHeaders},method);assert.equal(method.statusCode,405);
 const missing=response();await createMt5StatusHandler({createClientImpl:()=>fake.client,env:{},now:()=>NOW})({method:"GET",headers:authHeaders},missing);
 assert.equal(missing.statusCode,503);
});


test("MT5 status omits malformed binding identities instead of exposing coerced or unsafe values",async()=>{
 const rows=[
  {account_ref:"not-a-uuid",broker_login:"123456",broker_server:"Broker-Demo",connection_status:"CONNECTED",last_heartbeat_at:new Date(NOW).toISOString()},
  {account_ref:"00000000-0000-4000-8000-000000000077",broker_login:undefined,broker_server:"Broker-Demo",connection_status:"CONNECTED",last_heartbeat_at:new Date(NOW).toISOString()},
  {account_ref:"00000000-0000-4000-8000-000000000078",broker_login:"123456",broker_server:"Bad\r\nServer",connection_status:"CONNECTED",last_heartbeat_at:new Date(NOW).toISOString()},
  {account_ref:"00000000-0000-4000-8000-000000000079",broker_login:"123456",broker_server:"Broker-Demo",connection_status:"CONNECTED",last_heartbeat_at:new Date(NOW).toISOString()},
  {account_ref:"00000000-0000-4000-8000-000000000080",broker_login:"123456",broker_server:"Bad\\tServer",connection_status:"CONNECTED",last_heartbeat_at:new Date(NOW).toISOString()},
  {account_ref:"00000000-0000-4000-8000-000000000081",broker_login:"123456",broker_server:"Broker-Demo",broker_company:"Bad\\u0001Company",connection_status:"CONNECTED",last_heartbeat_at:new Date(NOW).toISOString()}
 ];
 const handler=createMt5StatusHandler({createClientImpl:()=>fakeClient(rows).client,env,now:()=>NOW});
 const res=response();await handler({method:"GET",headers:authHeaders},res);
 assert.equal(res.statusCode,200);
 assert.equal(res.body.accounts.length,2);
 assert.equal(res.body.accounts[0].brokerLogin,"123456");
 assert.equal(res.body.accounts[1].brokerCompany,null);
 assert.equal(JSON.stringify(res.body).includes("undefined"),false);
 assert.equal(JSON.stringify(res.body).includes("Bad"),false);
});
