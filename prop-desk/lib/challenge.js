export function challengeStatus(account) {
  if (!account || !Number.isFinite(account.progress) || !Number.isFinite(account.target) ||
      !Number.isFinite(account.daysDone) || !Number.isFinite(account.minDays) ||
      account.progress < 0 || account.target <= 0 || account.daysDone < 0 || account.minDays < 0) {
    return {valid:false,profitTargetMet:false,minimumDaysMet:false,ready:false};
  }
  const profitTargetMet=account.progress>=account.target;
  const minimumDaysMet=account.daysDone>=account.minDays;
  return {valid:true,profitTargetMet,minimumDaysMet,ready:profitTargetMet&&minimumDaysMet,
    targetRemainingPct:Math.max(0,account.target-account.progress),
    tradingDaysRemaining:Math.max(0,account.minDays-account.daysDone)};
}
