const transports=new Set(["MT4","MT5","API","FIX"]);
const modes=new Set(["DEMO","REAL"]);
const text=(v,max)=>typeof v==="string"&&v.trim().length>0&&v.trim().length<=max;
export function validateConnectionRequest(input){
 if(!input||typeof input!=="object")return {ok:false,reason:"INVALID_REQUEST"};
 if(!text(input.firmName,80)||!text(input.program,100)||!modes.has(input.accountMode)||
    !transports.has(input.transport)||!text(input.brokerServer,120))
   return {ok:false,reason:"MISSING_OR_INVALID_ACCOUNT_METADATA"};
 if(input.credentials!==undefined||input.password!==undefined||input.apiKey!==undefined||
    input.accessToken!==undefined||input.secret!==undefined)
   return {ok:false,reason:"CLIENT_SUPPLIED_SECRET_REJECTED"};
 return {ok:true,request:{firmName:input.firmName.trim(),program:input.program.trim(),
   accountMode:input.accountMode,transport:input.transport,brokerServer:input.brokerServer.trim(),
   requestedAt:typeof input.requestedAt==="string"?input.requestedAt:null,
   state:"REQUESTED",executionEnabled:false}};
}
export function canEnableExecution(connection,policy,accountSnapshot){
 if(!connection||connection.state!=="VERIFIED"||connection.executionEnabled!==false||
    !connection.adapterVerified||!connection.accountIdentityVerified||
    !connection.termsReviewed||!connection.demoLifecyclePassed||
    !policy||policy.verified!==true||!accountSnapshot||
    accountSnapshot.snapshotVerified!==true||accountSnapshot.snapshotSource!=="BROKER_READONLY")
   return {allowed:false,reason:"INTEGRATION_GATES_NOT_PASSED"};
 if(connection.accountMode==="REAL"&&connection.liveAuthorization!==true)
   return {allowed:false,reason:"EXPLICIT_LIVE_AUTHORIZATION_REQUIRED"};
 return {allowed:true,reason:"READY_FOR_SEPARATE_ORDER_GATE"};
}
