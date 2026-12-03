import test from "node:test";
import assert from "node:assert/strict";
import { createMt5ScalpingSettingsHandler } from "../handlers/mt5/scalping-settings.js";

const USER="00000000-0000-4000-8000-000000000076";
const ACCOUNT="00000000-0000-4000-8000-000000000101";
const env={SUPABASE_URL:"https://db.example.test",SUPABASE_SERVICE_ROLE_KEY:"service-role"};
function res(){return {headers:{},statusCode:200,body:null,setHeader(k,v){this.headers[k]=v;},status(n){this.statusCode=n;return this;},json(v){this.body=v;return this;}};}
function fakeDb({binding=true,stored=null}={}){
 const calls=[];
 const client={
  auth:{getUser:async token=>({data:{user:token==="valid"?{id:USER}:null},error:token==="valid"?null:new Error("bad token")})},
  from(table){
   const q={table,filters:[],select(columns){this.columns=columns;return this;},eq(k,v){this.filters.push([k,v]);return this;},
    maybeSingle:async()=>{calls.push({table,filters:this.filters,columns:this.columns});return table==="mt5_terminal_bindings"?{data:binding?{account_ref:ACCOUNT,account_mode:"DEMO"}:null,error:null}:{data:stored,error:null};},
    upsert:async(values,options)=>{calls.push({table,values,options});return {select:()=>({single:async()=>({data:{account_ref:ACCOUNT,symbol:"XAUUSD",lot_size:values.lot_size,updated_at:"2026-12-03T10:00:00.000Z"},error:null})})};}
   };return q;
  }
 };
 return {client,calls};
}
const headers={authorization:"Bearer valid"};
test("saves an owner-bound DEMO lot size without enabling execution",async()=>{
 const fake=fakeDb();const handler=createMt5ScalpingSettingsHandler({createClientImpl:()=>fake.client,env});
 const response=res();await handler({method:"PUT",headers,body:{accountRef:ACCOUNT,lotSize:0.02}},response);
 assert.equal(response.statusCode,200);assert.equal(response.body.settings.lotSize,0.02);
 assert.equal(response.body.executionEnabled,false);
 assert.equal(fake.calls[1].values.account_mode,"DEMO");
 assert.equal(fake.calls[1].values.user_id,USER);
});
test("rejects invalid lot sizes and accounts not owned by the caller",async()=>{
 const fake=fakeDb({binding:false});const handler=createMt5ScalpingSettingsHandler({createClientImpl:()=>fake.client,env});
 const bad=res();await handler({method:"PUT",headers,body:{accountRef:ACCOUNT,lotSize:0}},bad);assert.equal(bad.statusCode,400);
 const missing=res();await handler({method:"PUT",headers,body:{accountRef:ACCOUNT,lotSize:0.01}},missing);assert.equal(missing.statusCode,404);
});
test("requires authentication and rejects unsupported methods",async()=>{
 const fake=fakeDb();const handler=createMt5ScalpingSettingsHandler({createClientImpl:()=>fake.client,env});
 const unauth=res();await handler({method:"GET",headers:{},query:{accountRef:ACCOUNT}},unauth);assert.equal(unauth.statusCode,401);
 const method=res();await handler({method:"POST",headers},method);assert.equal(method.statusCode,405);
});
