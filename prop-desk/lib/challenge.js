export function challengeStatus(account) {
  const nums=["progress","target","daysDone","minDays"];
  if (!account || !nums.every(k=>typeof account[k]==="number"&&Number.isFinite(account[k])) ||
      account.progress<0 || account.progress>100 || account.target<=0 || account.target>100 ||
      !Number.isSafeInteger(account.daysDone) || !Number.isSafeInteger(account.minDays) ||
      account.daysDone<0 || account.minDays<0 || account.daysDone>365 || account.minDays>365) {
    return {valid:false,profitTargetMet:false,minimumDaysMet:false,ready:false};
  }
  const profitTargetMet=account.progress>=account.target;
  const minimumDaysMet=account.daysDone>=account.minDays;
  return {valid:true,profitTargetMet,minimumDaysMet,ready:profitTargetMet&&minimumDaysMet,
    targetRemainingPct:Math.max(0,account.target-account.progress),
    tradingDaysRemaining:Math.max(0,account.minDays-account.daysDone)};
}
