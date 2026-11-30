const pct = n => typeof n === "number" && Number.isFinite(n) && n > 0 && n <= 100;
export function validateRuleProfile(p) {
  if (!p || typeof p !== "object") return {ok:false,reason:"INVALID_PROFILE"};
  if (!["DEMO","REAL"].includes(p.accountMode) || !pct(p.dailyLoss) || !pct(p.overallLoss) ||
      !pct(p.riskPerTrade) || !pct(p.totalRisk) ||
      !["START_OF_DAY_BALANCE","START_OF_DAY_EQUITY"].includes(p.dailyBasis) ||
      !["INITIAL_BALANCE","HIGH_WATER_EQUITY"].includes(p.overallBasis) ||
      !Number.isSafeInteger(p.maxPositions) || p.maxPositions < 1 || p.maxPositions > 100 ||
      !["allowEA","allowScalping","allowNews","allowWeekend"].every(k=>typeof p[k]==="boolean") ||
      typeof p.rulesVersion!=="string" || !p.rulesVersion.trim()) return {ok:false,reason:"INCOMPLETE_RULE_PROFILE"};
  if (p.riskPerTrade > p.dailyLoss || p.totalRisk > p.overallLoss) return {ok:false,reason:"INCONSISTENT_LIMITS"};
  return {ok:true};
}
export function checkPlannedTrade(profile,state,trade) {
  const valid=validateRuleProfile(profile);
  if(!valid.ok)return {allowed:false,reasons:[valid.reason]};
  if(!state||!trade||state.accountMode!==profile.accountMode||state.verified!==true||
    ![state.dailyDrawdown,state.overallDrawdown,state.openRisk,trade.risk].every(n=>typeof n==="number"&&Number.isFinite(n)&&n>=0)||
    !Number.isSafeInteger(state.openPositions)||state.openPositions<0||
    !["STANDARD","SCALPING"].includes(trade.strategy)||
    !["usesEA","news","weekend"].every(k=>typeof trade[k]==="boolean")) return {allowed:false,reasons:["UNVERIFIED_ACCOUNT_STATE"]};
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
  return {allowed:reasons.length===0,reasons};
}
