import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { createMt5CommandStore } from "./command-store.js";

const PORT = Number(process.env.PORT || 8080);
const MULTI_TENANT_MODE = process.env.MT5_MULTI_TENANT_MODE === "true";
const TOKEN = process.env.MT5_BRIDGE_API_TOKEN || "";
const ACCOUNT_REF = process.env.MT5_EXPECTED_ACCOUNT_REF || "";
const EXPECTED_LOGIN = String(process.env.MT5_EXPECTED_LOGIN || "");
const EXPECTED_SERVER = process.env.MT5_EXPECTED_SERVER || "";
const EXPECTED_COMPANY = process.env.MT5_EXPECTED_COMPANY || "";
const EXPECTED_MODE = process.env.MT5_EXPECTED_ACCOUNT_MODE || "DEMO";
const BOT_MAGIC = Number(process.env.MT5_BOT_MAGIC_NUMBER || 62026001);
const COMMAND_QUEUE_ENABLED = process.env.MT5_COMMAND_QUEUE_ENABLED === "true";
const TERMINAL_COMMAND_PROTOCOL_ENABLED = process.env.MT5_TERMINAL_COMMAND_PROTOCOL_ENABLED === "true";
const SUPABASE_URL = process.env.SUPABASE_URL || "";
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const commandStore = COMMAND_QUEUE_ENABLED && !MULTI_TENANT_MODE ? createMt5CommandStore({
  supabaseUrl: SUPABASE_URL,
  serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY
}) : null;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_HEARTBEAT_AGE_MS = 5000;
const MAX_QUOTE_AGE_MS = 3000;
const state = { heartbeat: null, snapshot: null, updatedAt: 0 };

function send(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(data)
  });
  res.end(data);
}

function authorized(req) {
  const header = req.headers.authorization || "";
  const supplied = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!TOKEN || supplied.length !== TOKEN.length) return false;
  return timingSafeEqual(Buffer.from(supplied), Buffer.from(TOKEN));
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
  if (!hasM1 && !hasM5) return true;
  return hasM1 && hasM5 &&
    validCandleSeries(symbol.m1Candles, 60, 180) &&
    validCandleSeries(symbol.m5Candles, 300, 120) &&
    validCandleSeries(symbol.m15Candles, 900, 60) &&
    validCandleSeries(symbol.h1Candles, 3600, 40) &&
    validCandleSeries(symbol.h4Candles, 14400, 30);
}

function validBrokerDayHistory(history, snapshot) {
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
function validTimestamp(value) {
  if (!validText(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed <= Date.now() && Date.now() - parsed <= MAX_HEARTBEAT_AGE_MS;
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
function heartbeatIsCurrent() {
  return Boolean(state.heartbeat &&
    state.heartbeat.accountRef === ACCOUNT_REF &&
    state.heartbeat.accountMode === EXPECTED_MODE &&
    String(state.heartbeat.login) === EXPECTED_LOGIN &&
    state.heartbeat.server === EXPECTED_SERVER &&
    Date.now() - Date.parse(state.heartbeat.timestamp) >= 0 &&
    Date.now() - Date.parse(state.heartbeat.timestamp) <= MAX_HEARTBEAT_AGE_MS);
}
function accountIsCurrent() {
  return state.heartbeat && state.snapshot &&
    state.heartbeat.accountRef === ACCOUNT_REF &&
    state.snapshot.accountRef === ACCOUNT_REF &&
    state.heartbeat.accountMode === EXPECTED_MODE &&
    state.snapshot.accountMode === EXPECTED_MODE &&
    String(state.heartbeat.login) === EXPECTED_LOGIN &&
    state.heartbeat.server === EXPECTED_SERVER &&
    (!EXPECTED_COMPANY || (typeof state.heartbeat.company === "string" && state.heartbeat.company.trim().toLowerCase() === EXPECTED_COMPANY.trim().toLowerCase())) &&
    String(state.snapshot.login) === EXPECTED_LOGIN &&
    state.snapshot.server === EXPECTED_SERVER &&
    Date.now() - Date.parse(state.heartbeat.timestamp) >= 0 &&
    Date.now() - Date.parse(state.heartbeat.timestamp) <= MAX_HEARTBEAT_AGE_MS &&
    Date.now() - Date.parse(state.snapshot.timestamp) >= 0 &&
    Date.now() - Date.parse(state.snapshot.timestamp) <= MAX_QUOTE_AGE_MS &&
    Array.isArray(state.snapshot.symbols) &&
    Array.isArray(state.snapshot.positions) &&
    Array.isArray(state.snapshot.pendingOrders) &&
    state.snapshot.symbols.some(item => symbolSnapshot(item.symbol) !== null);
}
function tradeModeName(value) {
  return ({ 0: "DISABLED", 1: "LONG_ONLY", 2: "SHORT_ONLY", 3: "CLOSE_ONLY", 4: "FULL" })[value] || "DISABLED";
}
function symbolSnapshot(symbol) {
  const item = state.snapshot?.symbols?.find(entry => entry.symbol === symbol);
  if (!item || !positive(item.bid) || !positive(item.ask) || item.ask < item.bid ||
      !validText(item.symbol) || !Number.isSafeInteger(item.quoteTimeMsc)) return null;
  const asOf = new Date(item.quoteTimeMsc).toISOString();
  const age = Date.now() - item.quoteTimeMsc;
  if (age < 0 || age > MAX_QUOTE_AGE_MS) return null;
  return { ...item, asOf, ageMs: age };
}
function marketDataIsCurrent() {
  const snapshot = state.snapshot;
  return Boolean(snapshot &&
    validTimestamp(snapshot.timestamp, MAX_QUOTE_AGE_MS) &&
    Array.isArray(snapshot.symbols) &&
    snapshot.symbols.some(item => symbolSnapshot(item.symbol) !== null));
}
function portfolioPayload(accountRef) {
  if (accountRef !== ACCOUNT_REF || !accountIsCurrent()) return null;
  const hb = state.heartbeat;
  const snap = state.snapshot;
  const accountCurrency = snap.accountCurrency;
  const marketDataFresh = Array.isArray(snap.symbols) && snap.symbols.some(item => symbolSnapshot(item.symbol) !== null);
  const positions = (Array.isArray(snap.positions) ? snap.positions : []).map(p => {
    const isUsd = accountCurrency === "USD" && p.profitCurrency === "USD";
    return {
      ticket: p.ticket,
      source: Number(p.magic) === BOT_MAGIC && BOT_MAGIC !== 0 ? "BOT" : "MANUAL",
      valuationStatus: isUsd ? "VERIFIED" : "UNAVAILABLE",
      unrealizedProfitUsd: isUsd ? p.profitAccountCurrency : null,
      accountRef: ACCOUNT_REF,
      accountMode: EXPECTED_MODE,
      symbol: p.symbol,
      direction: p.direction,
      volume: p.volume,
      entryPrice: p.entryPrice,
      stopLoss: p.stopLoss,
      takeProfit: p.takeProfit
    };
  });
  return {
    accountRef: ACCOUNT_REF,
    accountMode: EXPECTED_MODE,
    connected: hb.terminalConnected === true && hb.brokerConnected === true && marketDataFresh,
    quoteSource: "MT5_TERMINAL",
    asOf: snap.timestamp,
    maxQuoteAgeMs: MAX_QUOTE_AGE_MS,
    balance: snap.balance,
    equity: snap.equity,
    freeMargin: snap.freeMargin,
    marginLevel: snap.marginLevel,
    leverage: snap.leverage,
    accountCurrency,
    positions,
    pendingOrders: snap.pendingOrders.map(order => ({
      ticket: String(order.ticket),
      source: Number(order.magic) === BOT_MAGIC && BOT_MAGIC !== 0 ? "BOT" : "MANUAL",
      accountRef: ACCOUNT_REF,
      accountMode: EXPECTED_MODE,
      symbol: order.symbol,
      orderType: order.orderType,
      volumeCurrent: order.volumeCurrent,
      priceOpen: order.priceOpen,
      stopLoss: order.stopLoss,
      takeProfit: order.takeProfit
    })),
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

async function handler(req, res) {
  const path = new URL(req.url, "http://localhost").pathname;
  if (req.method === "GET" && path === "/healthz") {
    return send(res, 200, { service: "young-tiger-mt5-telemetry-bridge", status: "ok" });
  }
  if (!authorized(req)) return send(res, 401, { error: "UNAUTHORIZED" });

  if (req.method === "GET" && path === "/v1/health") {
    return send(res, 200, {
      service: "young-tiger-mt5-telemetry-bridge",
      mode: EXPECTED_MODE + "_TELEMETRY_ONLY",
      connected: accountIsCurrent() &&
        state.heartbeat.terminalConnected === true &&
        state.heartbeat.brokerConnected === true,
      terminalConnected: state.heartbeat?.terminalConnected === true,
      brokerConnected: state.heartbeat?.brokerConnected === true,
      marketDataFresh: marketDataIsCurrent(),
      orderSubmissionEnabled: false,
      commandQueueEnabled: COMMAND_QUEUE_ENABLED && TERMINAL_COMMAND_PROTOCOL_ENABLED && EXPECTED_MODE === "DEMO",
      terminalCommandProtocolEnabled: TERMINAL_COMMAND_PROTOCOL_ENABLED && EXPECTED_MODE === "DEMO",
      asOf: new Date().toISOString()
    });
  }

  if (req.method === "POST" && path === "/v1/terminal/heartbeat") {
    let body;
    try { body = await readJson(req); }
    catch (error) { return send(res, error.message === "BODY_TOO_LARGE" ? 413 : 400, { error: error.message }); }
    if (body?.protocolVersion !== 1 || body.accountRef !== ACCOUNT_REF ||
        body.accountMode !== EXPECTED_MODE || String(body.login) !== EXPECTED_LOGIN ||
        !validTimestamp(body.timestamp) ||
        (state.heartbeat && Date.parse(body.timestamp) < Date.parse(state.heartbeat.timestamp)) ||
        body.broker !== "MT5" || body.server !== EXPECTED_SERVER ||
        (EXPECTED_COMPANY && (!validText(body.company) || body.company.trim().toLowerCase() !== EXPECTED_COMPANY.trim().toLowerCase())) ||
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
         !(TERMINAL_COMMAND_PROTOCOL_ENABLED && EXPECTED_MODE === "DEMO" && body.eaExecutionMode === "DEMO_CONTROL_V1"))) {
      return send(res, 403, { error: "MT5_DEMO_ACCOUNT_IDENTITY_OR_HEARTBEAT_INVALID" });
    }
    if (commandStore) {
      try {
        await commandStore.verifyAndTouchBinding(body);
      } catch (error) {
        const bindingError = String(error?.message || "").startsWith("MT5_TERMINAL_BINDING_");
        return send(res, bindingError ? 403 : 503, {
          error: bindingError ? "MT5_TERMINAL_BINDING_UNVERIFIED" : "MT5_COMMAND_STORE_UNAVAILABLE"
        });
      }
    }
    state.heartbeat = body;
    return send(res, 202, {
      accepted: true,
      accountMode: EXPECTED_MODE,
      orderSubmissionEnabled: false,
      commandQueueEnabled: COMMAND_QUEUE_ENABLED && TERMINAL_COMMAND_PROTOCOL_ENABLED && EXPECTED_MODE === "DEMO",
      terminalCommandProtocolEnabled: TERMINAL_COMMAND_PROTOCOL_ENABLED && EXPECTED_MODE === "DEMO"
    });
  }

  if (req.method === "POST" && path === "/v1/terminal/snapshot") {
    let body;
    try { body = await readJson(req); }
    catch (error) { return send(res, error.message === "BODY_TOO_LARGE" ? 413 : 400, { error: error.message }); }
    if (body?.protocolVersion !== 1 || body.accountRef !== ACCOUNT_REF ||
        body.accountMode !== EXPECTED_MODE || String(body.login) !== EXPECTED_LOGIN || !validText(body.timestamp) ||
        !validTimestamp(body.timestamp) || !state.heartbeat ||
        Date.parse(body.timestamp) < Date.parse(state.heartbeat.timestamp) ||
        (state.snapshot && Date.parse(body.timestamp) < Date.parse(state.snapshot.timestamp)) ||
        body.server !== EXPECTED_SERVER || !validText(body.accountCurrency) ||
        !finite(body.balance) || body.balance < 0 || !finite(body.equity) || body.equity < 0 ||
        !finite(body.freeMargin) || body.freeMargin < 0 ||
        !Array.isArray(body.positions) || !Array.isArray(body.pendingOrders) || !Array.isArray(body.symbols) ||
        body.positions.length > 500 || body.symbols.length > 100 ||
        !uniqueBy(body.positions, "ticket") || !uniqueBy(body.symbols, "symbol") ||
        state.heartbeat.accountRef !== ACCOUNT_REF ||
        state.heartbeat.accountMode !== EXPECTED_MODE ||
        String(state.heartbeat.login) !== EXPECTED_LOGIN ||
        state.heartbeat.server !== EXPECTED_SERVER ||
        (EXPECTED_COMPANY && (!validText(state.heartbeat.company) || state.heartbeat.company.trim().toLowerCase() !== EXPECTED_COMPANY.trim().toLowerCase())) ||
        Date.now() - Date.parse(state.heartbeat.timestamp) < 0 ||
        Date.now() - Date.parse(state.heartbeat.timestamp) > MAX_HEARTBEAT_AGE_MS ||
        Date.now() - Date.parse(body.timestamp) < 0 ||
        Date.now() - Date.parse(body.timestamp) > MAX_QUOTE_AGE_MS) {
      return send(res, 403, { error: "MT5_DEMO_SNAPSHOT_INVALID_OR_UNVERIFIED" });
    }
    const positionsValid = body.positions.every(p =>
      validText(p.ticket) && validText(p.symbol) && ["BUY", "SELL"].includes(p.direction) &&
      positive(p.volume) && positive(p.entryPrice) &&
      finite(p.stopLoss) && p.stopLoss >= 0 && finite(p.takeProfit) && p.takeProfit >= 0 &&
      finite(p.profitAccountCurrency) && validText(p.profitCurrency) &&
      Number.isSafeInteger(Number(p.magic))
    );
    const pendingOrdersValid = body.pendingOrders.length <= 500 &&
      new Set(body.pendingOrders.map(order => String(order?.ticket ?? ""))).size === body.pendingOrders.length &&
      body.pendingOrders.every(order =>
        validText(String(order.ticket ?? "")) && validText(order.symbol) &&
        Number.isInteger(order.orderType) && order.orderType >= 2 && order.orderType <= 7 &&
        positive(order.volumeInitial) && positive(order.volumeCurrent) &&
        order.volumeCurrent <= order.volumeInitial && positive(order.priceOpen) &&
        finite(order.stopLoss) && order.stopLoss >= 0 &&
        finite(order.takeProfit) && order.takeProfit >= 0 &&
        Number.isSafeInteger(Number(order.magic)) &&
        Number.isSafeInteger(order.setupTimeMsc) && order.setupTimeMsc > 0 &&
        order.setupTimeMsc <= Date.now() + 1000
      );
    const symbolsValid = body.symbols.every(s =>
      validText(s.symbol) && positive(s.bid) && positive(s.ask) && s.ask >= s.bid &&
      Number.isSafeInteger(s.quoteTimeMsc) && Number.isInteger(s.digits) && s.digits >= 0 && s.digits <= 8 && positive(s.point) &&
      positive(s.tradeTickSize) && positive(s.tradeTickValue) &&
      positive(s.tradeTickValueLoss) &&
      positive(s.contractSize) && positive(s.volumeMin) && positive(s.volumeMax) &&
      positive(s.volumeStep) && s.volumeMax >= s.volumeMin && s.volumeStep <= s.volumeMax &&
      Number.isInteger(s.stopsLevelPoints) && s.stopsLevelPoints >= 0 &&
      Number.isInteger(s.freezeLevelPoints) && s.freezeLevelPoints >= 0 &&
      Number.isInteger(s.tradeMode) && s.tradeMode >= 0 && s.tradeMode <= 4 &&
      validBrokerCandles(s)
    );
    if (!positionsValid || !pendingOrdersValid || !symbolsValid) return send(res, 400, { error: "MT5_SNAPSHOT_FIELDS_INVALID" });
    state.snapshot = body;
    state.updatedAt = Date.now();
    return send(res, 202, { accepted: true, accountMode: EXPECTED_MODE, positions: body.positions.length, symbols: body.symbols.length });
  }

  if (req.method === "GET" && path === "/v1/terminal/commands") {
    if (!COMMAND_QUEUE_ENABLED || !TERMINAL_COMMAND_PROTOCOL_ENABLED || EXPECTED_MODE !== "DEMO") {
      return send(res, 404, { error: "MT5_COMMAND_QUEUE_DISABLED" });
    }
    if (!heartbeatIsCurrent() || state.heartbeat.terminalConnected !== true ||
        state.heartbeat.brokerConnected !== true) {
      return send(res, 503, { error: "MT5_TERMINAL_HEARTBEAT_STALE_OR_DISCONNECTED" });
    }
    try {
      const commands = await commandStore.claimCommands(ACCOUNT_REF, 5);
      return send(res, 200, {
        accountRef: ACCOUNT_REF,
        accountMode: "DEMO",
        commands,
        orderSubmissionEnabled: false
      });
    } catch {
      return send(res, 503, { error: "MT5_COMMAND_QUEUE_UNAVAILABLE" });
    }
  }

  if (req.method === "GET" && path === "/v1/terminal/commands.txt") {
    if (!COMMAND_QUEUE_ENABLED || !TERMINAL_COMMAND_PROTOCOL_ENABLED || EXPECTED_MODE !== "DEMO" || !commandStore) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=us-ascii", "Cache-Control": "no-store" });
      return res.end("YTMT5ERR1|COMMAND_QUEUE_DISABLED\\n");
    }
    if (!heartbeatIsCurrent() || state.heartbeat.terminalConnected !== true ||
        state.heartbeat.brokerConnected !== true) {
      res.writeHead(503, { "Content-Type": "text/plain; charset=us-ascii", "Cache-Control": "no-store" });
      return res.end("YTMT5ERR1|TERMINAL_NOT_READY\\n");
    }
    try {
      const commands = await commandStore.claimCommands(ACCOUNT_REF, 5);
      const records = commands.map(command => {
        if (!/^[0-9a-f-]{36}$/i.test(command.id) ||
            command.accountRef !== ACCOUNT_REF || command.accountMode !== "DEMO" ||
            !["START_BOT", "STOP_BOT"].includes(command.commandType) ||
            !/^[A-Za-z0-9._~-]{1,128}$/.test(command.idempotencyKey)) {
          throw new Error("MT5_TEXT_COMMAND_INVALID");
        }
        const expires = Math.floor(Date.parse(command.expiresAt) / 1000);
        if (!Number.isSafeInteger(expires) || expires <= Math.floor(Date.now() / 1000) ||
            expires - Math.floor(Date.now() / 1000) > 60) throw new Error("MT5_TEXT_COMMAND_EXPIRED");
        return ["YTMT5CMD1", command.id, ACCOUNT_REF, "DEMO",
          command.commandType, command.idempotencyKey, String(expires)].join("|");
      });
      const body = records.length ? records.join("\\n") + "\\n" :
        "YTMT5EMPTY1|" + ACCOUNT_REF + "|DEMO\\n";
      res.writeHead(200, { "Content-Type": "text/plain; charset=us-ascii", "Cache-Control": "no-store" });
      return res.end(body);
    } catch {
      res.writeHead(503, { "Content-Type": "text/plain; charset=us-ascii", "Cache-Control": "no-store" });
      return res.end("YTMT5ERR1|COMMAND_QUEUE_UNAVAILABLE\\n");
    }
  }

  const textAcknowledgementMatch = path.match(/^\\/v1\\/terminal\\/commands\\/([0-9a-f-]{36})\\/ack\\.txt$/i);
  if (req.method === "POST" && textAcknowledgementMatch) {
    if (!COMMAND_QUEUE_ENABLED || !TERMINAL_COMMAND_PROTOCOL_ENABLED || EXPECTED_MODE !== "DEMO" || !commandStore) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=us-ascii", "Cache-Control": "no-store" });
      return res.end("YTMT5ERR1|COMMAND_QUEUE_DISABLED\\n");
    }
    if (!heartbeatIsCurrent() || state.heartbeat.terminalConnected !== true ||
        state.heartbeat.brokerConnected !== true) {
      res.writeHead(503, { "Content-Type": "text/plain; charset=us-ascii", "Cache-Control": "no-store" });
      return res.end("YTMT5ERR1|TERMINAL_NOT_READY\\n");
    }
    let body = "";
    try {
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (Buffer.byteLength(body) > 1024) throw new Error("BODY_TOO_LARGE");
      }
      const fields = body.trim().split("|");
      const commandId = textAcknowledgementMatch[1];
      if (fields.length !== 6 || fields[0] !== "YTMT5ACK1" ||
          fields[1] !== commandId ||
          !["APPLIED", "REJECTED", "UNKNOWN"].includes(fields[2]) ||
          !["CONFIRMED", "UNCONFIRMED"].includes(fields[3]) ||
          !["RUNNING", "STOPPED", "UNKNOWN"].includes(fields[4]) ||
          !["0", "1"].includes(fields[5])) throw new Error("ACK_INVALID");
      const outcome = fields[2];
      const acknowledgement = await commandStore.acknowledgeCommand({
        accountRef: ACCOUNT_REF,
        commandId,
        eventId: fields[1],
        outcome,
        evidence: {
          terminalStatus: fields[3],
          botState: fields[4],
          pendingOrdersCancelled: fields[5] === "1"
        }
      });
      res.writeHead(200, { "Content-Type": "text/plain; charset=us-ascii", "Cache-Control": "no-store" });
      return res.end("YTMT5ACKED1|" + fields[1] + "|" + String(acknowledgement?.state || outcome) + "\\n");
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=us-ascii", "Cache-Control": "no-store" });
      return res.end("YTMT5ERR1|ACK_INVALID_OR_UNAVAILABLE\\n");
    }
  }

  const acknowledgementMatch = path.match(/^\/v1\/terminal\/commands\/([0-9a-f-]{36})\/ack$/i);
  if (req.method === "POST" && acknowledgementMatch) {
    if (!COMMAND_QUEUE_ENABLED || !TERMINAL_COMMAND_PROTOCOL_ENABLED || EXPECTED_MODE !== "DEMO") {
      return send(res, 404, { error: "MT5_COMMAND_QUEUE_DISABLED" });
    }
    if (!heartbeatIsCurrent() ||
        state.heartbeat.terminalConnected !== true ||
        state.heartbeat.brokerConnected !== true) {
      return send(res, 503, { error: "MT5_TERMINAL_HEARTBEAT_STALE_OR_DISCONNECTED" });
    }
    let body;
    try { body = await readJson(req); }
    catch (error) { return send(res, error.message === "BODY_TOO_LARGE" ? 413 : 400, { error: error.message }); }
    try {
      const acknowledgement = await commandStore.acknowledgeCommand({
        accountRef: ACCOUNT_REF,
        commandId: acknowledgementMatch[1],
        eventId: body?.eventId,
        outcome: body?.outcome,
        evidence: body?.evidence || {}
      });
      return send(res, 200, { accepted: true, acknowledgement });
    } catch {
      return send(res, 400, { error: "MT5_COMMAND_ACKNOWLEDGEMENT_INVALID_OR_UNAVAILABLE" });
    }
  }

  const parsed = parseAccountPath(path);
  if (req.method === "GET" && parsed) {
    if (parsed.accountRef !== ACCOUNT_REF || !accountIsCurrent()) {
      return send(res, 503, { error: "MT5_TERMINAL_OR_ACCOUNT_STALE" });
    }
    if (parsed.resource === "portfolio") {
      const payload = portfolioPayload(parsed.accountRef);
      return payload ? send(res, 200, payload) : send(res, 503, { error: "MT5_PORTFOLIO_UNAVAILABLE" });
    }
    const item = symbolSnapshot(parsed.symbol);
    if (!item) return send(res, 503, { error: "MT5_SYMBOL_QUOTE_STALE_OR_MISSING" });
    if (parsed.resource === "quote") {
      return send(res, 200, {
        symbol: item.symbol,
        bid: item.bid,
        ask: item.ask,
        asOf: item.asOf,
        tradeAllowed: item.tradeAllowed === true &&
          state.heartbeat.terminalConnected === true &&
          state.heartbeat.brokerConnected === true &&
          state.heartbeat.terminalTradeAllowed === true &&
          state.heartbeat.mqlTradeAllowed === true &&
          state.heartbeat.accountTradeAllowed === true &&
          state.heartbeat.expertTradeAllowed === true
      });
    }
    if (parsed.resource === "market") {
      if (EXPECTED_MODE !== "DEMO" || !hasBrokerCandles(item) || !validBrokerCandles(item)) {
        return send(res, 403, { error: "MT5_DEMO_CANDLE_DATA_UNAVAILABLE" });
      }
      return send(res, 200, {
        source: "MT5",
        broker: "MT5",
        accountMode: "DEMO",
        accountRef: ACCOUNT_REF,
        login: EXPECTED_LOGIN,
        server: EXPECTED_SERVER,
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
}

if (MULTI_TENANT_MODE) {
  if (!validText(SUPABASE_URL) || !validText(SUPABASE_SERVICE_ROLE_KEY)) {
    throw new Error("Multi-tenant MT5 bridge requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  }
  const { startMultiTenantMt5Bridge } = await import("./multi-tenant-server.js");
  startMultiTenantMt5Bridge({
    port: PORT,
    supabaseUrl: SUPABASE_URL,
    serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY,
    commandQueueEnabled: COMMAND_QUEUE_ENABLED,
    terminalCommandProtocolEnabled: TERMINAL_COMMAND_PROTOCOL_ENABLED,
    botMagicNumber: BOT_MAGIC
  });
} else {
  if (!TOKEN || TOKEN.length < 24 || !ACCOUNT_REF || !/^[0-9]+$/.test(EXPECTED_LOGIN) ||
      !validText(EXPECTED_SERVER) || !["DEMO", "REAL"].includes(EXPECTED_MODE) || (EXPECTED_COMPANY && !validText(EXPECTED_COMPANY)) || !Number.isSafeInteger(BOT_MAGIC) || BOT_MAGIC < 0 ||
      (COMMAND_QUEUE_ENABLED && (EXPECTED_MODE !== "DEMO" || !validText(SUPABASE_URL) || !validText(SUPABASE_SERVICE_ROLE_KEY)))) {
    throw new Error("MT5 telemetry bridge requires API token, account reference, expected account mode/login/server, optional expected broker company and valid bot magic number.");
  }

  const server = http.createServer((req, res) => {
    handler(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, { error: "INTERNAL_ERROR" });
      else res.destroy();
    });
  });
  // Keep legacy single-account bridge connections bounded as well.
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  server.listen(PORT, "0.0.0.0", () => {
    console.log("Young Tiger MT5 " + EXPECTED_MODE + " telemetry-only bridge listening on", PORT);
  });
}
