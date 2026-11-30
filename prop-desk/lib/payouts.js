const statuses=new Set(["REQUESTED","APPROVED","PAID","REJECTED"]);
export function validatePayoutRecord(p){
 if(!p||typeof p!=="object"||typeof p.accountId!=="string"||!p.accountId.trim()||
    typeof p.amount!=="number"||!Number.isFinite(p.amount)||p.amount<=0||
    !statuses.has(p.status)||typeof p.date!=="string"||!/^\\d{4}-\\d{2}-\\d{2}$/.test(p.date))
  return {ok:false,reason:"INVALID_PAYOUT_RECORD"};
 return {ok:true};
}
export function payoutSummary(records){
 const list=Array.isArray(records)?records:[];
 return list.reduce((a,p)=>{
  if(!validatePayoutRecord(p).ok)return a;
  if(p.status==="PAID")a.paid+=p.amount;
  if(p.status==="REQUESTED"||p.status==="APPROVED")a.pending+=p.amount;
  if(p.status==="REJECTED")a.rejected+=p.amount;
  return a;
 },{paid:0,pending:0,rejected:0});
}
