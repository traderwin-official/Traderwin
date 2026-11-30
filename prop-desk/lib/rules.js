const pct = n => typeof n === "number" && Number.isFinite(n) && n > 0 && n <= 100;
export function validateRuleProfile(p) {
  if (!p || typeof p !== "object") return {ok:false,reason:"INVALID_PROFILE"};
  if (!["DEMO","REAL"].includes(p.accountMode) || !pct(p.dailyLoss) || !pct(p.overallLoss) ||
      !pct(p.riskPerTrade) || !pct(p.totalRisk) ||
      !["START_OF_DAY_BALANCE","START_OF_DAY_EQUITY"].includes(p.dailyBasis) ||
      !["INITIAL_BALANCE","HIGH_WATER_EQUITY"].includes(p.overallBasis) ||
      !Number.isSafeInteger(p.maxPositions) || p.maxPositions < 1 || p.maxPositions > 100 ||
      !["allowEA","allowScalping","allowNews","allowWeekend"].every(k=>typeof p[k]==="boolean") ||
      typeof p.rulesVersion!=="string" || !p.rulesVersion.trim() || typeof p.rulesSource!=="string" || !/^https:\/\//i.test(p.rulesSource.trim())) return {ok:false,reason:"INCOMPLETE_RULE_PROFILE"};
  if (p.riskPerTrade > p.dailyLoss || p.totalRisk > p.overallLoss) return {ok:false,reason:"INCONSISTENT_LIMITS"};
  return {ok:true};
}
const validateInputs=(profile,state,trade)=>{
 const valid=validateRuleProfile(profile);
 if(!valid.ok)return valid.reason;
 if(!state||!trade||state.accountMode!==profile.accountMode||
   ![state.dailyDrawdown,state.overallDrawdown,state.openRisk,trade.risk].every(n=>typeof n==="number"&&Number.isFinite(n)&&n>=0)||
   !Number.isSafeInteger(state.openPositions)||state.openPositions<0||
   !["STANDARD","SCALPING"].includes(trade.strategy)||
   !["usesEA","news","weekend"].every(k=>typeof trade[k]==="boolean")) return "INVALID_OR_UNVERIFIED_INPUTS";
 return null;
};
function assess(profile,state,trade){
 const reasons=[];
 if(state.dailyDrawdown+trade.risk>profile.dailyLoss)reasons.push("DAILY_LOSS_LIMIT");
 if(state.overallDrawdown+trade.risk>profile.overallLoss)reasons.push("OVERALL_LOSS_LIMIT");
 if(trade.risk>profile.riskPerTrade)reasons.push("PER_TRADE_RISK_LIMIT");
 if(state.openRisk+trade.risk>profile.totalRisk)reasons.push("TOTAL_OPEN_RISK_LIMIT");
 if(state.openPositions>=profile.maxPositions)reasons.push("MAX_POSITIONS");
 if(trade.strategy==="SCALPING"&&!profile.allowScalping)reasons.push("SCALPING_NOT_ALLOWED");
 if(trade.usesEA&&!profile.allowEA)reasons.push("EA_NOT_ALLOWED");
 if(trade.news&&!profile.allowNews)reasons.push("NEWS_TRADING_NOT_ALLOWED");
 if(trade.weekend&&!profile.allowWeekend)reasons.push("WEEKEND_HOLDING_NOT_ALLOWED");
 return reasons;
}
// Trusted server callers must supply a fresh, broker-verified account snapshot.
export function checkPlannedTrade(profile,state,trade) {
 const invalid=validateInputs(profile,state,trade);
 if(invalid||state.snapshotVerified!==true||state.snapshotSource!=="BROKER_READONLY")
   return {allowed:false,reasons:[invalid||"UNVERIFIED_BROKER_SNAPSHOT"],simulationOnly:false};
 const reasons=assess(profile,state,trade);
 return {allowed:reasons.length===0,reasons,simulationOnly:false};
}
// UI-only helper: accepts manually entered figures and never represents a live permission.
export function simulatePlannedTrade(profile,state,trade) {
 const invalid=validateInputs(profile,state,trade);
 if(invalid)return {allowed:false,reasons:[invalid],simulationOnly:true};
 const reasons=assess(profile,state,trade);
 return {allowed:reasons.length===0,reasons,simulationOnly:true};
}
