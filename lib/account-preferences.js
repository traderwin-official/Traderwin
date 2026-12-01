export function validateAccountPreferences(body = {}) {
  const mode = String(body.accountMode || "").toUpperCase();
  const risk = Number(body.maxRiskPerTradePct);
  const daily = Number(body.maxDailyLossPct);
  const isDemo = mode === "DEMO";
  const riskMin = isDemo ? 0.01 : 0.1;
  const riskMax = isDemo ? 0.25 : 2;
  const dailyMin = isDemo ? 0.1 : 0.5;
  const dailyMax = isDemo ? 1 : 10;

  if (!["DEMO", "REAL"].includes(mode) ||
      !Number.isFinite(risk) || risk < riskMin || risk > riskMax ||
      !Number.isFinite(daily) || daily < dailyMin || daily > dailyMax) {
    return {
      ok: false,
      error: isDemo
        ? "DEMO risk limits must be 0.01–0.25% per trade and 0.1–1% daily."
        : "REAL risk limits must be 0.1–2% per trade and 0.5–10% daily."
    };
  }
  if (mode === "REAL" && body.acknowledgeRealRisk !== true) {
    return { ok: false, error: "REAL risk acknowledgement is required." };
  }
  return { ok: true, mode, risk, daily };
}
