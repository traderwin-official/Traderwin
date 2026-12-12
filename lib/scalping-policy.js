export const SCALPING_STRATEGY_VERSION = "SHARED_SCALPING_ENGINE_V1";

export const MT5_DEMO_SCALPING_POLICY = Object.freeze({
  requireLiquiditySweepContinuation: true,
  maxBotExposures: 15,
  riskPerEntryPct: 0.5,
  maxTotalOpenRiskPct: 2.0,
  dailyLossLimitPct: 2,
  maxSpreadPoints: 8,
  portfolioActivationUsd: 20,
  portfolioGivebackPct: 20
});
