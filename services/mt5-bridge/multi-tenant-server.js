import http from "node:http";
import { createHash } from "node:crypto";
import { buildMt5BrokerDayHistoryEvidence } from "../../lib/mt5-broker-day-history-evidence.js";
import { createMt5DemoAccountGuardStateRepository } from "../../lib/mt5-demo-account-guard-state.js";
import { createMt5CommandStore } from "./command-store.js";
import { admitMt5DemoEntry } from "../../lib/mt5-demo-entry-admission.js";
import { buildMt5DemoServerDecision } from "../../lib/mt5-demo-server-decision.js";
import { decodeMt5AckRecord, encodeMt5CommandRecord, encodeMt5EmptyQueueRecord } from "./ascii-command-protocol.js";
import { encodeMt5ExecutionCommandRecord } from "./execution-command-protocol.js";

const MAX_BODY_BYTES = 256 * 1024;
const MAX_HEARTBEAT_AGE_MS = 5000;
const MAX_ACCOUNT_SNAPSHOT_AGE_MS = 5000;
const MAX_QUOTE_AGE_MS = 3000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha256Json = value => createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");

function send(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(data)
  });
  res.end(data);
}
function sendText(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=us-ascii",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body, "ascii")
  });
  res.end(body);
}
function readText(req, maxBytes = 256) {
  return new Promise((resolve, reject) => {
    let body = "";
    let settled = false;
    req.setEncoding("utf8");
    req.on("data", chunk => {
      if (settled) return;
      body += chunk;
      if (Buffer.byteLength(body, "utf8") > maxBytes) {
        settled = true;
        reject(new Error("BODY_TOO_LARGE"));
      }
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(body);
    });
    req.on("error", error => {
      if (!settled) { settled = true; reject(error); }
    });
  });
}

function validText(value) {
  return typeof value === "string" && value.trim().length > 0;
}
function validCandleSeries(rows, intervalSeconds, expectedCount) {
  if (!Array.isArray(rows) || rows.length !== expectedCount) return false;
  let previous = 0;
  for (const candle of rows) {
    if (!candle || !Number.isSafeInteger(candle.epoch) || candle.epoch <= 0 ||
        candle.epoch % intervalSeconds !== 0 ||
        ![candle.open,candle.high,candle.low,candle.close].every(finite) ||
        candle.low <= 0 || candle.high < candle.low ||
        candle.open < candle.low || candle.open > candle.high ||
        candle.close < candle.low || candle.close > candle.high ||
        candle.epoch * 1000 > Date.now() + 1000 ||
        (previous && candle.epoch <= previous)) return false;
    previous = candle.epoch;
  }
  return true;
}
function validBrokerCandles(symbol) {
  const hasM1 = Object.hasOwn(symbol, "m1Candles");
  const hasM5 = Object.hasOwn(symbol, "m5Candles");
  if (!hasM1 && !hasM5) return true; // legacy telemetry clients remain compatible
  return hasM1 && hasM5 &&
    validCandleSeries(symbol.m1Candles, 60, 180) &&
    validCandleSeries(symbol.m5Candles, 300, 120) &&
    validCandleSeries(symbol.m15Candles, 900, 60) &&
    validCandleSeries(symbol.h1Candles, 3600, 40) &&
    validCandleSeries(symbol.h4Candles, 14400, 30);
}

export function validBrokerDayHistory(history, snapshot) {
  if (!history || typeof history !== "object" || Array.isArray(history) ||
      history.source !== "MT5_ACCOUNT_HISTORY" ||
      history.accountRef !== snapshot.accountRef ||
      history.accountMode !== "DEMO" ||
      String(history.brokerLogin) !== String(snapshot.login) ||
      history.brokerServer !== snapshot.server ||
      typeof history.dayKey !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(history.dayKey) ||
      !Number.isFinite(Date.parse(history.dayKey + "T00:00:00.000Z")) ||
      new Date(history.dayKey + "T00:00:00.000Z").toISOString().slice(0,10) !== history.dayKey ||
      !Number.isInteger(history.brokerUtcOffsetSeconds) ||
      history.brokerUtcOffsetSeconds < -50400 || history.brokerUtcOffsetSeconds > 50400 ||
      !Number.isFinite(history.currentBalance) || history.currentBalance < 0 ||
      Math.abs(history.currentBalance - snapshot.balance) > 0.011 ||
      !Number.isInteger(history.declaredDealCount) ||
      history.declaredDealCount < 0 || history.declaredDealCount > 250 ||
      !Array.isArray(history.deals) ||
      history.declaredDealCount !== history.deals.length) return false;

  const dayStart = Date.parse(history.dayStartAt);
  const historyFrom = Date.parse(history.historyFrom);
  const historyThrough = Date.parse(history.historyThrough);
  const snapshotAt = Date.parse(history.snapshotAt);
  const offsetMs = history.brokerUtcOffsetSeconds * 1000;
  if (![dayStart, historyFrom, historyThrough, snapshotAt].every(Number.isFinite) ||
      history.snapshotAt !== snapshot.timestamp || historyThrough !== snapshotAt ||
      historyFrom > dayStart || historyThrough < snapshotAt ||
      dayStart > snapshotAt || snapshotAt > Date.now() + 1000 ||
      Date.now() - snapshotAt > 10000) return false;
  const brokerMidnight = new Date(dayStart + offsetMs);
  if (brokerMidnight.toISOString().slice(0,10) !== history.dayKey ||
      brokerMidnight.getUTCHours() !== 0 ||
      brokerMidnight.getUTCMinutes() !== 0 ||
      brokerMidnight.getUTCSeconds() !== 0 ||
      brokerMidnight.getUTCMilliseconds() !== 0) return false;

  const tickets = new Set();
  for (const deal of history.deals) {
    if (!deal || typeof deal.ticket !== "string" ||
        !/^\d{1,24}$/.test(deal.ticket) || tickets.has(deal.ticket) ||
        !Number.isInteger(deal.dealType) || deal.dealType < 0 || deal.dealType > 17 ||
        !Number.isSafeInteger(deal.timeMsc) ||
        deal.timeMsc < dayStart || deal.timeMsc > historyThrough + 999 ||
        !finite(deal.profit) || !finite(deal.commission) ||
        !finite(deal.swap) || !finite(deal.fee)) return false;
    tickets.add(deal.ticket);
  }
  return true;
}

function hasBrokerCandles(symbol) {
  return Object.hasOwn(symbol, "m1Candles") &&
    Object.hasOwn(symbol, "m5Candles") &&
    Object.hasOwn(symbol, "m15Candles") &&
    Object.hasOwn(symbol, "h1Candles") &&
    Object.hasOwn(symbol, "h4Candles");
}

function positive(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}
function finite(value) {
  return typeof value === "number" && Number.isFinite(value);
}
function validTimestamp(value, maxAgeMs) {
  if (!validText(value)) return false;
  const parsed = Date.parse(value);
  const age = Date.now() - parsed;
  return Number.isFinite(parsed) && age >= 0 && age <= maxAgeMs;
}
function uniqueBy(items, key) {
  const seen = new Set();
  for (const item of items) {
    const value = item?.[key];
    if (value === undefined || value === null || seen.has(String(value))) return false;
    seen.add(String(value));
  }
  return true;
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    let settled = false;
    let tooLarge = false;
    req.setEncoding("utf8");
    req.on("data", chunk => {
      if (tooLarge) return;
      body += chunk;
      if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
        tooLarge = true;
        body = "";
        settled = true;
        reject(new Error("BODY_TOO_LARGE"));
      }
    });
    req.on("end", () => {
      if (tooLarge) return;
      try {
        const parsed = JSON.parse(body);
        if (!settled) {
          settled = true;
          resolve(parsed);
        }
      } catch {
        if (!settled) {
          settled = true;
          reject(new Error("INVALID_JSON"));
        }
      }
    });
    req.on("error", error => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
  });
}
function parseAccountPath(path) {
  const decodeSegment = value => {
    try {
      const decoded = decodeURIComponent(value);
      if (!decoded || /[\/\\\u0000-\u001f\u007f]/.test(decoded)) return null;
      return decoded;
    } catch {
      return null;
    }
  };
  const symbolMatch = path.match(/^\/v1\/accounts\/([^/]+)\/symbols\/([^/]+)\/(specification|quote|market)$/);
  if (symbolMatch) {
    const accountRef = decodeSegment(symbolMatch[1]);
    const symbol = decodeSegment(symbolMatch[2]);
    if (!accountRef || !symbol) return null;
    return { accountRef, symbol, resource: symbolMatch[3] };
  }
  const portfolioMatch = path.match(/^\/v1\/accounts\/([^/]+)\/portfolio$/);
  if (portfolioMatch) {
    const accountRef = decodeSegment(portfolioMatch[1]);
    return accountRef ? { accountRef, resource: "portfolio" } : null;
  }
  return null;
}
function tradeModeName(value) {
  return ({ 0: "DISABLED", 1: "LONG_ONLY", 2: "SHORT_ONLY", 3: "CLOSE_ONLY", 4: "FULL" })[value] || "DISABLED";
}
function heartbeatIsCurrent(accountState, binding) {
  const hb = accountState?.heartbeat;
  return Boolean(hb && hb.accountRef === binding.accountRef &&
    hb.accountMode === binding.accountMode &&
    String(hb.login) === binding.brokerLogin &&
    hb.server === binding.brokerServer &&
    validTimestamp(hb.timestamp, MAX_HEARTBEAT_AGE_MS));
}
function symbolSnapshot(accountState, symbol) {
  const item = accountState?.snapshot?.symbols?.find(entry => entry.symbol === symbol);
  if (!item || !positive(item.bid) || !positive(item.ask) || item.ask < item.bid ||
      !validText(item.symbol) || !Number.isSafeInteger(item.quoteTimeMsc)) return null;
  const asOf = new Date(item.quoteTimeMsc).toISOString();
  const age = Date.now() - item.quoteTimeMsc;
  if (age < 0 || age > MAX_QUOTE_AGE_MS) return null;
  return { ...item, asOf, ageMs: age };
}
function marketDataIsCurrent(accountState) {
  const snapshot = accountState?.snapshot;
  return Boolean(snapshot &&
    validTimestamp(snapshot.timestamp, MAX_QUOTE_AGE_MS) &&
    Array.isArray(snapshot.symbols) &&
    snapshot.symbols.some(item => symbolSnapshot(accountState, item.symbol) !== null));
}
function accountIsCurrent(accountState, binding) {
  const hb = accountState?.heartbeat;
  const snap = accountState?.snapshot;
  return Boolean(hb && snap &&
    heartbeatIsCurrent(accountState, binding) &&
    snap.accountRef === binding.accountRef &&
    snap.accountMode === binding.accountMode &&
    String(snap.login) === binding.brokerLogin &&
    snap.server === binding.brokerServer &&
    validTimestamp(snap.timestamp, MAX_ACCOUNT_SNAPSHOT_AGE_MS) &&
    Array.isArray(snap.symbols) &&
    Array.isArray(snap.positions) &&
    Array.isArray(snap.pendingOrders));
}
function portfolioPayload(accountState, binding, botMagicNumber) {
  if (!accountIsCurrent(accountState, binding)) return null;
  const hb = accountState.heartbeat;
  const snap = accountState.snapshot;
  const marketDataFresh = snap.symbols.some(item => symbolSnapshot(accountState, item.symbol) !== null);
  const positions = (Array.isArray(snap.positions) ? snap.positions : []).map(position => {
    const verifiedUsd = snap.accountCurrency === "USD" && position.profitCurrency === "USD";
    return {
      ticket: position.ticket,
      status: "OPEN",
      source: Number(position.magic) === botMagicNumber ? "BOT" : "MANUAL",
      valuationStatus: verifiedUsd ? "VERIFIED" : "UNAVAILABLE",
      profitUsd: verifiedUsd ? position.profitAccountCurrency : null,
      unrealizedProfitUsd: verifiedUsd ? position.profitAccountCurrency : null,
      accountRef: binding.accountRef,
      accountMode: binding.accountMode,
      symbol: position.symbol,
      direction: position.direction,
      volume: position.volume,
      entryPrice: position.entryPrice,
      stopLoss: position.stopLoss,
      takeProfit: position.takeProfit,
      stopRiskAccountCurrency: Number(position.magic) === botMagicNumber ? position.stopRiskAccountCurrency : null,
      stopRiskStatus: Number(position.magic) === botMagicNumber ? position.stopRiskStatus : "NOT_APPLICABLE"
    };
  });
  return {
    userId: binding.userId,
    accountRef: binding.accountRef,
    accountMode: binding.accountMode,
    // A fresh broker account snapshot remains readable for protection checks
    // when the symbol quote stream is stale. Entry admission separately checks
    // emergency.marketDataConnected and the market endpoint's quote freshness.
    connected: hb.terminalConnected === true && hb.brokerConnected === true,
    quoteSource: "MT5_TERMINAL",
    asOf: snap.timestamp,
    maxQuoteAgeMs: MAX_QUOTE_AGE_MS,
    balance: snap.balance,
    equity: snap.equity,
    freeMargin: snap.freeMargin,
    marginLevel: snap.marginLevel,
    leverage: snap.leverage,
    accountCurrency: snap.accountCurrency,
    positions,
    pendingOrders: snap.pendingOrders.map(order => ({
      ...order, status: "PENDING",
      source: Number(order.magic) === botMagicNumber ? "BOT" : "MANUAL",
      accountRef: binding.accountRef, accountMode: binding.accountMode
    })),
    recentDeals: (Array.isArray(snap.recentDeals) ? snap.recentDeals : []).map(deal => ({
      ...deal, source: Number(deal.magic) === botMagicNumber ? "BOT" : "MANUAL",
      accountRef: binding.accountRef, accountMode: binding.accountMode
    })),
    accountGuardState: accountState.guardState || null,
    reconciliationAsOf: snap.timestamp,
    emergency: {
      marketDataConnected: marketDataFresh,
      brokerConnected: hb.brokerConnected === true,
      killSwitchActive: hb.killSwitchActive,
      killSwitchSupported: true,
      botEnabled: hb.botEnabled,
      brokerHeartbeatAsOf: hb.timestamp,
      maxBrokerHeartbeatAgeMs: MAX_HEARTBEAT_AGE_MS
    }
  };
}

export function createMultiTenantMt5BridgeHandler({
  supabaseUrl,
  serviceRoleKey,
  commandQueueEnabled = false,
  terminalCommandProtocolEnabled = false,
  executionCommandProtocolV2Enabled = false,
  demoAutonomousEntriesEnabled = false,
  botMagicNumber = 62026001,
  fetchImpl = globalThis.fetch,
  env = process.env,
  now = () => Date.now(),
  decisionBuilder = buildMt5DemoServerDecision
} = {}) {
  if (!Number.isSafeInteger(botMagicNumber) || botMagicNumber <= 0) {
    throw new TypeError("MT5 multi-tenant bridge requires a positive bot magic number.");
  }
  const store = createMt5CommandStore({ supabaseUrl, serviceRoleKey, fetchImpl, botMagicNumber });
  const guardStateRepository = createMt5DemoAccountGuardStateRepository({
    db: {
      rpc: async (name, args) => {
        if (name !== "mt5_update_demo_account_guard_state") {
          return { data: null, error: new Error("MT5_DEMO_GUARD_RPC_NOT_ALLOWED") };
        }
        try { return { data: await store.updateDemoAccountGuardState(args), error: null }; }
        catch (error) { return { data: null, error }; }
      }
    }
  });
  const accounts = new Map();

  async function maybeEnqueueDemoEntry(binding, accountState) {
    if (demoAutonomousEntriesEnabled !== true || !commandQueueEnabled ||
        !executionCommandProtocolV2Enabled || binding.accountMode !== "DEMO" ||
        accountState.heartbeat?.eaExecutionMode !== "DEMO_EXECUTION_V2" ||
        accountState.heartbeat.botEnabled !== true ||
        accountState.heartbeat.killSwitchActive !== false ||
        accountState.heartbeat.terminalTradeAllowed !== true ||
        accountState.heartbeat.mqlTradeAllowed !== true ||
        accountState.heartbeat.accountTradeAllowed !== true ||
        accountState.heartbeat.expertTradeAllowed !== true ||
        !accountIsCurrent(accountState, binding)) return null;

    const snapshot = accountState.snapshot;
    const guard = accountState.guardState;
    if (!guard || guard.accountRef !== binding.accountRef ||
        guard.lastSnapshotAt !== snapshot.timestamp ||
        !Number.isFinite(guard.dayStartBalance) || guard.dayStartBalance <= 0) return null;

    const botPositions = snapshot.positions.filter(position =>
      Number(position.magic) === botMagicNumber
    );
    const botPending = snapshot.pendingOrders.filter(order =>
      Number(order.magic) === botMagicNumber
    );
    const allExposures = [...botPositions, ...botPending];
    if (allExposures.some(item => item.stopRiskStatus !== "VERIFIED" ||
        !finite(item.stopRiskAccountCurrency) || item.stopRiskAccountCurrency < 0)) return null;

    const openRiskCurrency = allExposures.reduce((sum, item) =>
      sum + item.stopRiskAccountCurrency, 0);
    const dailyLossPercent = Math.max(0,
      (guard.dayStartBalance - snapshot.equity) / guard.dayStartBalance * 100);
    if (!finite(openRiskCurrency) || !finite(dailyLossPercent)) return null;

    const configuredSymbols = validText(env.MT5_DEMO_APPROVED_SYMBOLS)
      ? env.MT5_DEMO_APPROVED_SYMBOLS.split(",").map(value => value.trim()).filter(Boolean)
      : ["XAUUSD", "frxXAUUSD"];
    const config = {
      approvedSymbols: configuredSymbols,
      magicNumber: botMagicNumber,
      riskPercent: 0.5,
      maxTotalRiskPercent: 2,
      dailyLossLimitPercent: 2,
      maxPositions: 15,
      maxSpreadPoints: Number(env.MT5_DEMO_MAX_SPREAD_POINTS || 8)
    };
    const riskState = {
      verified: true,
      accountRef: binding.accountRef,
      dailyLossPercent,
      openRiskCurrency
    };

    for (const instrument of configuredSymbols) {
      const decision = await decisionBuilder({
        binding, snapshot, instrument, env, now
      });
      if (!decision || decision.status !== "DECISION" || decision.executionReady !== true) continue;
      const admission = admitMt5DemoEntry({
        binding, decision, snapshot, riskState, config, nowMs: now()
      });
      if (!admission.admitted) continue;
      const idempotencyKey = "yt-entry:" + sha256Json({
        accountRef: binding.accountRef,
        instrument: decision.instrument,
        direction: decision.direction,
        signalAsOf: decision.signalAsOf,
        strategyVersion: decision.strategyVersion
      });
      return store.enqueueAdmittedMarketOrder({
        binding, admission, idempotencyKey, expiresInSeconds: 30
      });
    }
    return null;
  }

  async function authenticate(req, pathAccountRef = "") {
    const accountRef = String(req.headers["x-mt5-account-ref"] || pathAccountRef || "").trim();
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!UUID_RE.test(accountRef) || !validText(token)) {
      return { error: "MT5_TERMINAL_UNAUTHORIZED", status: 401 };
    }
    try {
      const binding = await store.authenticateTerminal(accountRef, token);
      if (pathAccountRef && pathAccountRef !== binding.accountRef) {
        return { error: "MT5_ACCOUNT_REFERENCE_MISMATCH", status: 403 };
      }
      return { binding };
    } catch (error) {
      const revoked = String(error?.message || "").includes("REVOKED");
      return { error: revoked ? "MT5_TERMINAL_BINDING_REVOKED" : "MT5_TERMINAL_UNAUTHORIZED", status: revoked ? 403 : 401 };
    }
  }

  return async function handler(req, res) {
    const url = new URL(req.url, "http://localhost");
    const path = url.pathname;
    if (req.method === "GET" && path === "/healthz") {
      return send(res, 200, { service: "young-tiger-mt5-multi-tenant-bridge", status: "ok" });
    }

    const parsed = parseAccountPath(path);
    const pathAccountRef = parsed?.accountRef || "";
    const auth = await authenticate(req, pathAccountRef);
    if (auth.error) return send(res, auth.status, { error: auth.error });
    const binding = auth.binding;
    let accountState = accounts.get(binding.accountRef);
    if (!accountState) {
      accountState = { heartbeat: null, snapshot: null, updatedAt: 0, guardState: null };
      accounts.set(binding.accountRef, accountState);
    }

    if (req.method === "GET" && path === "/v1/health") {
      return send(res, 200, {
        service: "young-tiger-mt5-multi-tenant-bridge",
        accountRef: binding.accountRef,
        accountMode: binding.accountMode,
        connected: accountIsCurrent(accountState, binding) &&
          accountState.heartbeat.terminalConnected === true &&
          accountState.heartbeat.brokerConnected === true &&
          marketDataIsCurrent(accountState),
        terminalConnected: accountState.heartbeat?.terminalConnected === true,
        brokerConnected: accountState.heartbeat?.brokerConnected === true,
        marketDataFresh: marketDataIsCurrent(accountState),
        commandQueueEnabled: commandQueueEnabled && binding.accountMode === "DEMO" && terminalCommandProtocolEnabled,
        terminalCommandProtocolEnabled: terminalCommandProtocolEnabled && binding.accountMode === "DEMO",
        executionCommandProtocolV2Enabled: executionCommandProtocolV2Enabled && commandQueueEnabled && binding.accountMode === "DEMO" && accountState.heartbeat?.eaExecutionMode === "DEMO_EXECUTION_V2",
        orderSubmissionEnabled: false,
        asOf: new Date().toISOString()
      });
    }

    if (req.method === "POST" && path === "/v1/terminal/heartbeat") {
      let body;
      try { body = await readJson(req); }
      catch (error) { return send(res, error.message === "BODY_TOO_LARGE" ? 413 : 400, { error: error.message }); }
      if (body?.protocolVersion !== 1 || body.accountRef !== binding.accountRef ||
          body.accountMode !== binding.accountMode || String(body.login) !== binding.brokerLogin ||
          body.server !== binding.brokerServer ||
          (binding.brokerCompany && String(body.company || "").trim().toLowerCase() !== binding.brokerCompany.trim().toLowerCase()) ||
          !validTimestamp(body.timestamp, MAX_HEARTBEAT_AGE_MS) ||
          (accountState.heartbeat && Date.parse(body.timestamp) < Date.parse(accountState.heartbeat.timestamp)) ||
          body.broker !== "MT5" ||
          typeof body.terminalConnected !== "boolean" ||
          typeof body.brokerConnected !== "boolean" ||
          typeof body.terminalTradeAllowed !== "boolean" ||
          typeof body.mqlTradeAllowed !== "boolean" ||
          typeof body.accountTradeAllowed !== "boolean" ||
          typeof body.expertTradeAllowed !== "boolean" ||
          typeof body.botEnabled !== "boolean" ||
          typeof body.killSwitchActive !== "boolean" ||
          body.killSwitchSupported !== true ||
          (body.eaExecutionMode !== "TELEMETRY_ONLY" &&
           !(terminalCommandProtocolEnabled && binding.accountMode === "DEMO" && body.eaExecutionMode === "DEMO_CONTROL_V1") &&
           !(executionCommandProtocolV2Enabled && commandQueueEnabled && binding.accountMode === "DEMO" && body.eaExecutionMode === "DEMO_EXECUTION_V2"))) {
        return send(res, 403, { error: "MT5_TERMINAL_HEARTBEAT_IDENTITY_INVALID" });
      }
      try { await store.touchAuthenticatedBinding(binding, body); }
      catch { return send(res, 403, { error: "MT5_TERMINAL_BINDING_UPDATE_REJECTED" }); }
      accountState.heartbeat = body;
      return send(res, 202, {
        accepted: true,
        accountRef: binding.accountRef,
        accountMode: binding.accountMode,
        commandQueueEnabled: commandQueueEnabled && binding.accountMode === "DEMO" && terminalCommandProtocolEnabled,
        terminalCommandProtocolEnabled: terminalCommandProtocolEnabled && binding.accountMode === "DEMO",
        executionCommandProtocolV2Enabled: executionCommandProtocolV2Enabled && commandQueueEnabled && binding.accountMode === "DEMO" && accountState.heartbeat?.eaExecutionMode === "DEMO_EXECUTION_V2",
        orderSubmissionEnabled: false
      });
    }

    if (req.method === "POST" && path === "/v1/terminal/snapshot") {
      let body;
      try { body = await readJson(req); }
      catch (error) { return send(res, error.message === "BODY_TOO_LARGE" ? 413 : 400, { error: error.message }); }
      if (body?.protocolVersion !== 1 || body.accountRef !== binding.accountRef ||
          body.accountMode !== binding.accountMode || String(body.login) !== binding.brokerLogin ||
          body.server !== binding.brokerServer || !validText(body.timestamp) ||
          !validTimestamp(body.timestamp, MAX_QUOTE_AGE_MS) || !accountState.heartbeat ||
          Date.parse(body.timestamp) < Date.parse(accountState.heartbeat.timestamp) ||
          !heartbeatIsCurrent(accountState, binding) ||
          !validText(body.accountCurrency) || !finite(body.balance) || body.balance < 0 ||
          !finite(body.equity) || body.equity < 0 ||
          !finite(body.freeMargin) || body.freeMargin < 0 ||
          !Array.isArray(body.positions) || !Array.isArray(body.pendingOrders) ||
          !Array.isArray(body.symbols) ||
          (body.recentDeals !== undefined && !Array.isArray(body.recentDeals)) ||
          body.positions.length > 500 || body.symbols.length > 100 ||
          (body.pendingOrders?.length || 0) > 500 || (body.recentDeals?.length || 0) > 100 ||
          !uniqueBy(body.positions, "ticket") || !uniqueBy(body.symbols, "symbol") ||
          (body.pendingOrders && !uniqueBy(body.pendingOrders, "ticket")) ||
          (body.recentDeals && !uniqueBy(body.recentDeals, "ticket"))) {
        return send(res, 403, { error: "MT5_TERMINAL_SNAPSHOT_INVALID" });
      }
      const positionsValid = body.positions.every(position =>
        validText(position.ticket) && validText(position.symbol) &&
        ["BUY", "SELL"].includes(position.direction) &&
        positive(position.volume) && positive(position.entryPrice) &&
        finite(position.stopLoss) && position.stopLoss >= 0 &&
        finite(position.takeProfit) && position.takeProfit >= 0 &&
        finite(position.profitAccountCurrency) && validText(position.profitCurrency) &&
        Number.isSafeInteger(Number(position.magic)) &&
        (Number(position.magic) !== botMagicNumber ||
          (position.stopRiskStatus === "VERIFIED" &&
           finite(position.stopRiskAccountCurrency) && position.stopRiskAccountCurrency >= 0))
      );
      const pendingOrdersValid = (body.pendingOrders || []).every(order =>
        validText(order.ticket) && validText(order.symbol) &&
        Number.isInteger(order.orderType) && order.orderType >= 0 && order.orderType <= 7 &&
        positive(order.volumeInitial) && positive(order.volumeCurrent) &&
        order.volumeCurrent <= order.volumeInitial &&
        positive(order.priceOpen) && finite(order.stopLoss) && order.stopLoss >= 0 &&
        finite(order.takeProfit) && order.takeProfit >= 0 &&
        Number.isSafeInteger(Number(order.magic)) &&
        Number.isSafeInteger(order.setupTimeMsc) && order.setupTimeMsc > 0 &&
        order.setupTimeMsc <= Date.now() + 1000 &&
        (Number(order.magic) !== botMagicNumber ||
          (order.stopRiskStatus === "VERIFIED" &&
           finite(order.stopRiskAccountCurrency) && order.stopRiskAccountCurrency >= 0)));
      const recentDealsValid = (body.recentDeals || []).every(deal =>
        validText(deal.ticket) && validText(deal.orderTicket) &&
        validText(deal.positionId) && validText(deal.symbol) &&
        Number.isInteger(deal.dealType) && deal.dealType >= 0 && deal.dealType <= 16 &&
        Number.isInteger(deal.entryType) && deal.entryType >= 0 && deal.entryType <= 3 &&
        positive(deal.volume) && positive(deal.price) &&
        finite(deal.profit) && finite(deal.commission) && finite(deal.swap) &&
        Number.isSafeInteger(Number(deal.magic)) &&
        Number.isSafeInteger(deal.timeMsc) && deal.timeMsc > 0 &&
        deal.timeMsc <= Date.now() + 1000);
      const brokerDayHistoryValid = body.brokerDayHistory === undefined ||
        validBrokerDayHistory(body.brokerDayHistory, body);
      const symbolsValid = body.symbols.every(symbol =>
        validText(symbol.symbol) && positive(symbol.bid) && positive(symbol.ask) &&
        symbol.ask >= symbol.bid && Number.isSafeInteger(symbol.quoteTimeMsc) &&
        Number.isInteger(symbol.digits) && symbol.digits >= 0 && symbol.digits <= 8 &&
        positive(symbol.point) && positive(symbol.tradeTickSize) && positive(symbol.tradeTickValue) &&
        positive(symbol.tradeTickValueLoss) &&
        positive(symbol.contractSize) && positive(symbol.volumeMin) && positive(symbol.volumeMax) &&
        positive(symbol.volumeStep) && symbol.volumeMax >= symbol.volumeMin &&
        symbol.volumeStep <= symbol.volumeMax &&
        Number.isInteger(symbol.stopsLevelPoints) && symbol.stopsLevelPoints >= 0 &&
        Number.isInteger(symbol.freezeLevelPoints) && symbol.freezeLevelPoints >= 0 &&
        Number.isInteger(symbol.tradeMode) && symbol.tradeMode >= 0 && symbol.tradeMode <= 4 &&
        validBrokerCandles(symbol)
      );
      if (!positionsValid || !symbolsValid || !pendingOrdersValid || !recentDealsValid) return send(res, 400, { error: "MT5_TERMINAL_SNAPSHOT_FIELDS_INVALID" });

      // A complete broker-day envelope is converted into server-derived evidence
      // and persisted before it can be supplied to the scalping admission gate.
      // Failure to persist does not hide the broker portfolio, but clears guard
      // state so the strategy remains fail-closed and cannot admit a new entry.
      accountState.guardState = null;
      if (binding.accountMode === "DEMO" && body.brokerDayHistory && brokerDayHistoryValid) {
        try {
          const history = body.brokerDayHistory;
          const baseline = buildMt5BrokerDayHistoryEvidence({
            accountRef: binding.accountRef,
            accountMode: binding.accountMode,
            brokerLogin: binding.brokerLogin,
            brokerServer: binding.brokerServer,
            dayKey: history.dayKey,
            dayStartAt: history.dayStartAt,
            historyFrom: history.historyFrom,
            historyThrough: history.historyThrough,
            snapshotAt: history.snapshotAt,
            brokerUtcOffsetSeconds: history.brokerUtcOffsetSeconds,
            currentBalance: history.currentBalance,
            deals: history.deals,
            declaredDealCount: history.declaredDealCount,
            maxDeals: 250
          });
          const botPositions = body.positions.filter(position =>
            Number(position.magic) === botMagicNumber
          );
          if (body.accountCurrency !== "USD" ||
              botPositions.some(position => position.profitCurrency !== "USD" ||
                !finite(position.profitAccountCurrency))) {
            throw new Error("MT5_DEMO_GUARD_REQUIRES_VERIFIED_USD_VALUATION");
          }
          const botFloatingProfitUsd = botPositions.reduce(
            (total, position) => total + position.profitAccountCurrency, 0
          );
          if (!Number.isFinite(botFloatingProfitUsd)) {
            throw new Error("MT5_DEMO_GUARD_FLOATING_PROFIT_INVALID");
          }
          const snapshotEvidenceSha256 = sha256Json({
            protocol: "YT_MT5_DEMO_GUARD_SNAPSHOT_V1",
            accountRef: binding.accountRef,
            brokerLogin: binding.brokerLogin,
            brokerServer: binding.brokerServer,
            dayKey: history.dayKey,
            snapshotAt: history.snapshotAt,
            currentBalance: history.currentBalance,
            equity: body.equity,
            botPositions: botPositions.map(position => ({
              ticket: position.ticket,
              magic: Number(position.magic),
              profitAccountCurrency: position.profitAccountCurrency,
              profitCurrency: position.profitCurrency
            })).sort((left, right) => left.ticket.localeCompare(right.ticket))
          });
          accountState.guardState = await guardStateRepository.recordVerifiedSnapshot({
            userId: binding.userId,
            scope: { broker: "MT5", accountMode: "DEMO", accountRef: binding.accountRef },
            dayKey: history.dayKey,
            brokerLogin: binding.brokerLogin,
            brokerServer: binding.brokerServer,
            baseline,
            snapshot: {
              asOf: history.snapshotAt,
              botFloatingProfitUsd,
              evidenceSha256: snapshotEvidenceSha256
            }
          });
        } catch {
          accountState.guardState = null;
        }
      }
      accountState.snapshot = body;
      accountState.updatedAt = Date.now();
      return send(res, 202, {
        accepted: true,
        accountRef: binding.accountRef,
        accountMode: binding.accountMode,
        positions: body.positions.length,
        symbols: body.symbols.length
      });
    }

    if (req.method === "GET" && path === "/v2/terminal/execution-commands.txt") {
      if (!commandQueueEnabled || !executionCommandProtocolV2Enabled ||
          binding.accountMode !== "DEMO" ||
          accountState.heartbeat?.eaExecutionMode !== "DEMO_EXECUTION_V2") {
        return sendText(res, 404, "YTMT5ERROR2|EXECUTION_PROTOCOL_DISABLED\n");
      }
      if (!heartbeatIsCurrent(accountState, binding) ||
          accountState.heartbeat.terminalConnected !== true ||
          accountState.heartbeat.brokerConnected !== true) {
        return sendText(res, 503, "YTMT5ERROR2|HEARTBEAT_STALE_OR_DISCONNECTED\n");
      }
      try {
        // Entry generation is a separate explicit DEMO-only flag. It remains
        // off unless the paired terminal advertises the v2 executor and the
        // user has started the bot with every broker trade permission enabled.
        if (demoAutonomousEntriesEnabled === true) {
          await maybeEnqueueDemoEntry(binding, accountState);
        }
        const commands = await store.claimExecutionCommands(binding.accountRef, 5);
        if (!commands.length) return sendText(res, 200, "YTMT5EMPTY2|" + binding.accountRef + "|DEMO\n");
        return sendText(res, 200, commands.map(command =>
          encodeMt5ExecutionCommandRecord(command)
        ).join(""));
      } catch {
        return sendText(res, 503, "YTMT5ERROR2|EXECUTION_QUEUE_UNAVAILABLE\n");
      }
    }

    const executionAckMatch = path.match(/^\/v2\/terminal\/execution-commands\/([0-9a-f-]{36})\/ack$/i);
    if (req.method === "POST" && executionAckMatch) {
      if (!commandQueueEnabled || !executionCommandProtocolV2Enabled ||
          binding.accountMode !== "DEMO" ||
          accountState.heartbeat?.eaExecutionMode !== "DEMO_EXECUTION_V2") {
        return send(res, 404, { error: "MT5_EXECUTION_PROTOCOL_V2_DISABLED" });
      }
      if (!heartbeatIsCurrent(accountState, binding) ||
          accountState.heartbeat.terminalConnected !== true ||
          accountState.heartbeat.brokerConnected !== true) {
        return send(res, 503, { error: "MT5_TERMINAL_HEARTBEAT_STALE_OR_DISCONNECTED" });
      }
      let body;
      try { body = await readJson(req); }
      catch (error) { return send(res, error.message === "BODY_TOO_LARGE" ? 413 : 400, { error: error.message }); }
      try {
        const acknowledgement = await store.acknowledgeCommand({
          accountRef: binding.accountRef,
          commandId: executionAckMatch[1],
          eventId: body?.eventId,
          outcome: body?.outcome,
          evidence: body?.evidence || {},
          brokerSnapshot: accountState.snapshot
        });
        return send(res, 200, { accepted: true, acknowledgement });
      } catch {
        return send(res, 400, { error: "MT5_EXECUTION_ACKNOWLEDGEMENT_INVALID_OR_UNAVAILABLE" });
      }
    }

    if (req.method === "GET" && path === "/v1/terminal/commands.txt") {
      if (!commandQueueEnabled || !terminalCommandProtocolEnabled || binding.accountMode !== "DEMO") {
        return sendText(res, 404, "YTMT5ERROR1|COMMAND_QUEUE_DISABLED\n");
      }
      if (!heartbeatIsCurrent(accountState, binding) ||
          accountState.heartbeat.terminalConnected !== true ||
          accountState.heartbeat.brokerConnected !== true) {
        return sendText(res, 503, "YTMT5ERROR1|HEARTBEAT_STALE_OR_DISCONNECTED\n");
      }
      try {
        const commands = await store.claimCommands(binding.accountRef, 5);
        if (!commands.length) return sendText(res, 200, encodeMt5EmptyQueueRecord(binding.accountRef));
        const records = commands.map(command => encodeMt5CommandRecord(command)).join("");
        return sendText(res, 200, records);
      } catch {
        return sendText(res, 503, "YTMT5ERROR1|COMMAND_QUEUE_UNAVAILABLE\n");
      }
    }

    const textAckMatch = path.match(/^\/v1\/terminal\/commands\/([0-9a-f-]{36})\/ack\.txt$/i);
    if (req.method === "POST" && textAckMatch) {
      if (!commandQueueEnabled || !terminalCommandProtocolEnabled || binding.accountMode !== "DEMO") {
        return sendText(res, 404, "YTMT5ERROR1|COMMAND_QUEUE_DISABLED\n");
      }
      if (!heartbeatIsCurrent(accountState, binding) ||
          accountState.heartbeat.terminalConnected !== true ||
          accountState.heartbeat.brokerConnected !== true) {
        return sendText(res, 503, "YTMT5ERROR1|HEARTBEAT_STALE_OR_DISCONNECTED\n");
      }
      let body;
      try { body = await readText(req, 256); }
      catch (error) {
        return sendText(res, error.message === "BODY_TOO_LARGE" ? 413 : 400,
          error.message === "BODY_TOO_LARGE" ? "YTMT5ERROR1|BODY_TOO_LARGE\n" : "YTMT5ERROR1|INVALID_BODY\n");
      }
      try {
        const ack = decodeMt5AckRecord(body);
        // The text EA journal uses the command UUID as its stable event ID.
        // Bind the acknowledgement identity to the authenticated URL command.
        if (ack.eventId !== textAckMatch[1]) {
          return sendText(res, 400, "YTMT5ERROR1|ACK_EVENT_ID_MISMATCH\\n");
        }
        const acknowledgement = await store.acknowledgeCommand({
          accountRef: binding.accountRef,
          commandId: textAckMatch[1],
          eventId: ack.eventId,
          outcome: ack.outcome,
          evidence: ack.evidence,
          brokerSnapshot: accountState.snapshot
        });
        return sendText(res, 200,
          "YTMT5ACKED1|" + acknowledgement.eventId + "|" + acknowledgement.state + "\n");
      } catch {
        return sendText(res, 400, "YTMT5ERROR1|ACKNOWLEDGEMENT_INVALID_OR_UNAVAILABLE\n");
      }
    }

    if (req.method === "GET" && path === "/v1/terminal/commands") {
      if (!commandQueueEnabled || !terminalCommandProtocolEnabled || binding.accountMode !== "DEMO") {
        return send(res, 404, { error: "MT5_DEMO_COMMAND_QUEUE_DISABLED" });
      }
      if (!heartbeatIsCurrent(accountState, binding) ||
          accountState.heartbeat.terminalConnected !== true ||
          accountState.heartbeat.brokerConnected !== true) {
        return send(res, 503, { error: "MT5_TERMINAL_HEARTBEAT_STALE_OR_DISCONNECTED" });
      }
      try {
        const commands = await store.claimCommands(binding.accountRef, 5);
        return send(res, 200, {
          accountRef: binding.accountRef,
          accountMode: "DEMO",
          commands,
          orderSubmissionEnabled: false
        });
      } catch {
        return send(res, 503, { error: "MT5_COMMAND_QUEUE_UNAVAILABLE" });
      }
    }

    const ackMatch = path.match(/^\/v1\/terminal\/commands\/([0-9a-f-]{36})\/ack$/i);
    if (req.method === "POST" && ackMatch) {
      if (!commandQueueEnabled || !terminalCommandProtocolEnabled || binding.accountMode !== "DEMO") {
        return send(res, 404, { error: "MT5_DEMO_COMMAND_QUEUE_DISABLED" });
      }
      if (!heartbeatIsCurrent(accountState, binding) ||
          accountState.heartbeat.terminalConnected !== true ||
          accountState.heartbeat.brokerConnected !== true) {
        return send(res, 503, { error: "MT5_TERMINAL_HEARTBEAT_STALE_OR_DISCONNECTED" });
      }
      let body;
      try { body = await readJson(req); }
      catch (error) { return send(res, error.message === "BODY_TOO_LARGE" ? 413 : 400, { error: error.message }); }
      try {
        const acknowledgement = await store.acknowledgeCommand({
          accountRef: binding.accountRef,
          commandId: ackMatch[1],
          eventId: body?.eventId,
          outcome: body?.outcome,
          evidence: body?.evidence || {},
          brokerSnapshot: accountState.snapshot
        });
        return send(res, 200, { accepted: true, acknowledgement });
      } catch {
        return send(res, 400, { error: "MT5_COMMAND_ACKNOWLEDGEMENT_INVALID_OR_UNAVAILABLE" });
      }
    }

    if (req.method === "GET" && parsed) {
      if (!accountIsCurrent(accountState, binding)) {
        return send(res, 503, { error: "MT5_TERMINAL_OR_ACCOUNT_STALE" });
      }
      if (parsed.resource === "portfolio") {
        const payload = portfolioPayload(accountState, binding, botMagicNumber);
        return payload ? send(res, 200, payload) : send(res, 503, { error: "MT5_PORTFOLIO_UNAVAILABLE" });
      }
      const item = symbolSnapshot(accountState, parsed.symbol);
      if (!item) return send(res, 503, { error: "MT5_SYMBOL_QUOTE_STALE_OR_MISSING" });
      if (parsed.resource === "quote") {
        return send(res, 200, {
          symbol: item.symbol,
          bid: item.bid,
          ask: item.ask,
          asOf: item.asOf,
          tradeAllowed: item.tradeAllowed === true &&
            accountState.heartbeat.terminalConnected === true &&
            accountState.heartbeat.brokerConnected === true &&
            accountState.heartbeat.terminalTradeAllowed === true &&
            accountState.heartbeat.mqlTradeAllowed === true &&
            accountState.heartbeat.accountTradeAllowed === true &&
            accountState.heartbeat.expertTradeAllowed === true
        });
      }
      if (parsed.resource === "market") {
        if (binding.accountMode !== "DEMO" || !hasBrokerCandles(item) || !validBrokerCandles(item)) {
          return send(res, 403, { error: "MT5_DEMO_CANDLE_DATA_UNAVAILABLE" });
        }
        return send(res, 200, {
          source: "MT5",
          broker: "MT5",
          accountMode: "DEMO",
          accountRef: binding.accountRef,
          login: binding.brokerLogin,
          server: binding.brokerServer,
          instrument: item.symbol,
          bid: item.bid,
          ask: item.ask,
          quoteAsOf: item.asOf,
          receivedAt: new Date().toISOString(),
          m1Candles: item.m1Candles,
          m5Candles: item.m5Candles,
          m15Candles: item.m15Candles,
          h1Candles: item.h1Candles,
          h4Candles: item.h4Candles
        });
      }
      return send(res, 200, {
        symbol: item.symbol,
        digits: item.digits,
        point: item.point,
        tradeTickSize: item.tradeTickSize,
        tradeTickValue: item.tradeTickValue,
        tradeTickValueLoss: item.tradeTickValueLoss,
        contractSize: item.contractSize,
        volumeMin: item.volumeMin,
        volumeMax: item.volumeMax,
        volumeStep: item.volumeStep,
        stopsLevelPoints: item.stopsLevelPoints,
        freezeLevelPoints: item.freezeLevelPoints,
        tradeMode: tradeModeName(item.tradeMode),
        currencyBase: item.currencyBase || null,
        currencyProfit: item.currencyProfit || null,
        currencyMargin: item.currencyMargin || null
      });
    }

    return send(res, 404, { error: "NOT_FOUND" });
  };
}

export function startMultiTenantMt5Bridge({
  port = Number(process.env.PORT || 8080),
  supabaseUrl = process.env.SUPABASE_URL || "",
  serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "",
  commandQueueEnabled = process.env.MT5_COMMAND_QUEUE_ENABLED === "true",
  terminalCommandProtocolEnabled = process.env.MT5_TERMINAL_COMMAND_PROTOCOL_ENABLED === "true",
  executionCommandProtocolV2Enabled = process.env.MT5_EXECUTION_COMMAND_PROTOCOL_V2_ENABLED === "true",
  botMagicNumber = Number(process.env.MT5_BOT_MAGIC_NUMBER || 62026001)
} = {}) {
  const handler = createMultiTenantMt5BridgeHandler({ supabaseUrl, serviceRoleKey, commandQueueEnabled, terminalCommandProtocolEnabled, executionCommandProtocolV2Enabled, botMagicNumber });
  const server = http.createServer((req, res) => {
    handler(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, { error: "INTERNAL_ERROR" });
      else res.destroy();
    });
  });
  // Bound slow request bodies and header delivery so authenticated terminals
  // cannot hold bridge connections open indefinitely.
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  server.listen(port, "0.0.0.0", () => {
    console.log("Young Tiger MT5 multi-tenant telemetry bridge listening on", port);
  });
  return server;
}
