import { createHash } from "node:crypto";
import { admitMt5DemoEntry } from "./mt5-demo-entry-admission.js";
import { MT5_DEMO_SCALPING_POLICY } from "./scalping-policy.js";

const finite = Number.isFinite;
const validText = value => typeof value === "string" && value.trim().length > 0;
const wait = reason => Object.freeze({ status: "WAIT", reason });
const sha256 = value => createHash("sha256").update(value, "utf8").digest("hex");

function current(value, nowMs, maxAgeMs) {
  const timestamp = Date.parse(value || "");
  return finite(timestamp) && timestamp <= nowMs + 1000 &&
    nowMs - timestamp >= -1000 && nowMs - timestamp <= maxAgeMs;
}

/**
 * One bounded DEMO entry cycle. It requires the authenticated paired terminal
 * to be running, a current broker snapshot and the exact verified broker-day
 * guard snapshot. A decision is evaluated server-side and then passed through
 * the independent risk-admission gate before the idempotent queue callback.
 */
export async function runMt5DemoEntryCycle({
  enabled = false, binding, heartbeat, snapshot, guardState,
  botMagicNumber, decisionBuilder, enqueueAdmittedMarketOrder,
  env = {}, now = () => Date.now()
} = {}) {
  const observedNow = now();
  if (enabled !== true) return wait("DEMO_AUTONOMOUS_ENTRIES_DISABLED");
  if (!binding || binding.accountMode !== "DEMO" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(binding.accountRef || "") ||
      !validText(binding.userId) || !validText(binding.brokerLogin) || !validText(binding.brokerServer)) {
    return wait("PAIRED_DEMO_BINDING_REQUIRED");
  }
  if (!heartbeat || heartbeat.accountRef !== binding.accountRef ||
      heartbeat.accountMode !== "DEMO" || String(heartbeat.login) !== binding.brokerLogin ||
      heartbeat.server !== binding.brokerServer || heartbeat.eaExecutionMode !== "DEMO_EXECUTION_V2" ||
      !current(heartbeat.timestamp, observedNow, 5000) ||
      heartbeat.terminalConnected !== true || heartbeat.brokerConnected !== true ||
      heartbeat.botEnabled !== true || heartbeat.killSwitchActive !== false ||
      heartbeat.terminalTradeAllowed !== true || heartbeat.mqlTradeAllowed !== true ||
      heartbeat.accountTradeAllowed !== true || heartbeat.expertTradeAllowed !== true) {
    return wait("TERMINAL_NOT_STARTED_OR_TRADING_NOT_PERMITTED");
  }
  if (!snapshot || snapshot.accountRef !== binding.accountRef ||
      snapshot.accountMode !== "DEMO" || snapshot.login !== binding.brokerLogin ||
      snapshot.server !== binding.brokerServer || snapshot.accountCurrency !== "USD" ||
      !current(snapshot.timestamp, observedNow, 5000) ||
      !finite(snapshot.balance) || snapshot.balance <= 0 ||
      !finite(snapshot.equity) || snapshot.equity <= 0 ||
      !finite(snapshot.freeMargin) || snapshot.freeMargin <= 0 ||
      !Array.isArray(snapshot.positions) || !Array.isArray(snapshot.pendingOrders) ||
      !Array.isArray(snapshot.symbols)) return wait("FRESH_USD_DEMO_SNAPSHOT_REQUIRED");
  if (!guardState || guardState.accountRef !== binding.accountRef ||
      guardState.lastSnapshotAt !== snapshot.timestamp ||
      !finite(guardState.dayStartBalance) || guardState.dayStartBalance <= 0) {
    return wait("VERIFIED_BROKER_DAY_GUARD_REQUIRED");
  }
  if (!Number.isSafeInteger(botMagicNumber) || botMagicNumber <= 0 ||
      typeof decisionBuilder !== "function" || typeof enqueueAdmittedMarketOrder !== "function") {
    return wait("DEMO_ENTRY_CYCLE_NOT_CONFIGURED");
  }

  const exposures = [
    ...snapshot.positions.filter(item => Number(item.magic) === botMagicNumber),
    ...snapshot.pendingOrders.filter(item => Number(item.magic) === botMagicNumber)
  ];
  if (exposures.some(item => item.stopRiskStatus !== "VERIFIED" ||
      !finite(item.stopRiskAccountCurrency) || item.stopRiskAccountCurrency < 0)) {
    return wait("OPEN_OR_PENDING_RISK_UNVERIFIED");
  }
  const openRiskCurrency = exposures.reduce((sum, item) => sum + item.stopRiskAccountCurrency, 0);
  const dailyLossPercent = Math.max(0,
    (guardState.dayStartBalance - snapshot.equity) / guardState.dayStartBalance * 100);
  if (!finite(openRiskCurrency) || !finite(dailyLossPercent)) return wait("VERIFIED_RISK_STATE_REQUIRED");

  const approvedUniverse = ["XAUUSD", "frxXAUUSD"];
  const configuredSymbols = validText(env.MT5_DEMO_APPROVED_SYMBOLS)
    ? env.MT5_DEMO_APPROVED_SYMBOLS.split(",").map(value => value.trim())
    : approvedUniverse;
  const approvedSymbols = approvedUniverse.filter(symbol => configuredSymbols.includes(symbol));
  if (!approvedSymbols.length) return wait("NO_APPROVED_DEMO_INSTRUMENT_CONFIGURED");
  const configuredSpreadPoints = Number(env.MT5_DEMO_MAX_SPREAD_POINTS || MT5_DEMO_SCALPING_POLICY.maxSpreadPoints);
  const config = {
    approvedSymbols, magicNumber: botMagicNumber,
    riskPercent: MT5_DEMO_SCALPING_POLICY.riskPerEntryPct,
    maxTotalRiskPercent: MT5_DEMO_SCALPING_POLICY.maxTotalOpenRiskPct,
    dailyLossLimitPercent: MT5_DEMO_SCALPING_POLICY.dailyLossLimitPct,
    maxPositions: MT5_DEMO_SCALPING_POLICY.maxBotExposures,
    maxSpreadPoints: configuredSpreadPoints
  };
  if (!finite(config.maxSpreadPoints) || config.maxSpreadPoints <= 0) {
    return wait("SAFE_DEMO_POLICY_REQUIRED");
  }
  const riskState = {
    verified: true, accountRef: binding.accountRef,
    dailyLossPercent, openRiskCurrency
  };

  for (const instrument of approvedSymbols) {
    let decision;
    try {
      decision = await decisionBuilder({ binding, snapshot, instrument, env, now });
    } catch {
      continue;
    }
    if (!decision || decision.status !== "DECISION" || decision.executionReady !== true) continue;
    const admission = admitMt5DemoEntry({
      binding, decision, snapshot, riskState, config, nowMs: observedNow
    });
    if (!admission.admitted) continue;
    const keyMaterial = JSON.stringify({
      accountRef: binding.accountRef, instrument: decision.instrument,
      direction: decision.direction, signalCandleEpoch: decision.signalCandleEpoch,
      strategyVersion: decision.strategyVersion
    });
    const idempotencyKey = "yt-entry:" + sha256(keyMaterial);
    try {
      const command = await enqueueAdmittedMarketOrder({
        binding, admission, idempotencyKey, expiresInSeconds: 30
      });
      return Object.freeze({ status: "QUEUED", reason: admission.reason, command });
    } catch {
      return wait("DEMO_COMMAND_ENQUEUE_FAILED");
    }
  }
  return wait("NO_SERVER_APPROVED_DEMO_ENTRY");
}
