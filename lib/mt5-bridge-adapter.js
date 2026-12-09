import { buildMt5MarketOrderIntent, buildMt5RiskSizedMarketOrderIntent, validateMt5SymbolSpec } from "./mt5-execution-guard.js";
import { latestContiguousCandles } from "./scalping-engine.js";
import { evaluateMt5MarketRiskGate } from "./mt5-market-risk-gate.js";
import { validatePropFirmRiskTelemetry } from "./prop-firm-risk-telemetry.js";

const validText = value => typeof value === "string" && value.trim().length > 0;
const finite = value => typeof value === "number" && Number.isFinite(value);
const positive = value => finite(value) && value > 0;

function safeAccountRef(value) {
  if (!validText(value) || value.length > 160) throw new RangeError("Invalid MT5 account reference.");
  return value;
}

/**
 * Server-only client for a separately hosted MT5 terminal bridge.
 * Portfolio snapshots support separately bound DEMO and REAL accounts.
 * Order preparation and any close operation remain DEMO-only and non-live.
 * The bridge must run beside a logged-in MT5 terminal; Vercel/serverless
 * cannot load the Windows terminal directly.
 */
export function createMt5BridgeAdapter({
  baseUrl,
  brokerCode = "MT5",
  apiToken,
  fetchImpl = globalThis.fetch,
  maxQuoteAgeMs = 5000,
  maxBrokerHeartbeatAgeMs = 5000,
  maxExecutionQuoteAgeMs = 1500,
  maxExecutionSpreadPoints = 20,
  allowDemoClose = false,
  marketGateEvaluator = evaluateMt5MarketRiskGate,
  now = () => Date.now()
} = {}) {
  let endpoint;
  try { endpoint = new URL(baseUrl); } catch { throw new TypeError("A valid MT5 bridge URL is required."); }
  if (!/^(?:MT5|[A-Z][A-Z0-9_]{1,25}_MT5)$/.test(brokerCode) || endpoint.protocol !== "https:" || !validText(apiToken) || apiToken.length < 24 ||
      typeof fetchImpl !== "function" || !Number.isSafeInteger(maxQuoteAgeMs) || maxQuoteAgeMs <= 0 ||
      !Number.isSafeInteger(maxBrokerHeartbeatAgeMs) || maxBrokerHeartbeatAgeMs <= 0 ||
      !Number.isSafeInteger(maxExecutionQuoteAgeMs) || maxExecutionQuoteAgeMs <= 0 ||
      !Number.isFinite(maxExecutionSpreadPoints) || maxExecutionSpreadPoints < 0 ||
      typeof allowDemoClose !== "boolean" || typeof marketGateEvaluator !== "function" || typeof now !== "function") {
    throw new TypeError("MT5 bridge requires HTTPS, a server-side token, fetch, a positive quote-age limit and explicit close configuration.");
  }
  const root = endpoint.toString().replace(/\/$/, "");

  async function request(path, options = {}) {
    const response = await fetchImpl(`${root}${path}`, {
      method: options.method || "GET",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        Accept: "application/json",
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : {})
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error(`MT5 bridge request failed (${response.status}).`);
    const payload = await response.json();
    if (!payload || typeof payload !== "object") throw new Error("Invalid MT5 bridge response.");
    return payload;
  }

  function validCandleRows(rows, intervalSeconds, expectedCount, observedNow) {
    if (!Array.isArray(rows) || rows.length !== expectedCount) return false;
    let previous = 0;
    for (const candle of rows) {
      if (!candle || !Number.isSafeInteger(candle.epoch) || candle.epoch <= 0 ||
          candle.epoch % intervalSeconds !== 0 ||
          ![candle.open,candle.high,candle.low,candle.close].every(finite) ||
          candle.low <= 0 || candle.high < candle.low ||
          candle.open < candle.low || candle.open > candle.high ||
          candle.close < candle.low || candle.close > candle.high ||
          candle.epoch * 1000 > observedNow + 1000 ||
          (previous && candle.epoch <= previous)) return false;
      previous = candle.epoch;
    }
    return true;
  }

  return {
    broker: brokerCode,
    capabilities: Object.freeze({ readDemo: true, readReal: false, closeDemo: allowDemoClose, closeReal: false, openReal: false }),
    async loadScalpingMarketData(scope, symbol) {
      if (scope?.accountMode !== "DEMO") {
        throw new Error("MT5 scalping market data is DEMO-only; REAL strategy data is disabled.");
      }
      const accountRef = safeAccountRef(scope.accountRef);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(accountRef)) {
        throw new Error("MT5 scalping requires a UUID-shaped paired account reference.");
      }
      if (!validText(symbol) || symbol.length > 64) throw new TypeError("An exact MT5 broker symbol is required.");
      const payload = await request(
        `/v1/accounts/${encodeURIComponent(accountRef)}/symbols/${encodeURIComponent(symbol)}/market`
      );
      const observedNow = now();
      if (payload.source !== "MT5" || payload.broker !== "MT5" ||
          payload.accountMode !== "DEMO" || payload.accountRef !== accountRef ||
          payload.instrument !== symbol ||
          typeof payload.login !== "string" || !/^[1-9][0-9]{0,19}$/.test(payload.login) ||
          !validText(payload.server) || payload.server.length > 128 ||
          !finite(payload.bid) || payload.bid <= 0 ||
          !finite(payload.ask) || payload.ask < payload.bid) {
        throw new Error("MT5 scalping feed account, broker, instrument or Bid/Ask identity is invalid.");
      }
      const quoteAsOfMs = Date.parse(payload.quoteAsOf);
      const receivedAtMs = Date.parse(payload.receivedAt);
      if (!finite(observedNow) || !Number.isFinite(quoteAsOfMs) ||
          !Number.isFinite(receivedAtMs) || quoteAsOfMs > observedNow + 1000 ||
          receivedAtMs > observedNow + 1000 ||
          observedNow - quoteAsOfMs < 0 ||
          observedNow - quoteAsOfMs > Math.min(maxExecutionQuoteAgeMs, maxQuoteAgeMs) ||
          observedNow - receivedAtMs < 0 || observedNow - receivedAtMs > maxQuoteAgeMs) {
        throw new Error("MT5 scalping quote is stale, future-dated or outside the strict freshness window.");
      }
      if (!validCandleRows(payload.m1Candles,60,180,observedNow) ||
          !validCandleRows(payload.m5Candles,300,120,observedNow) ||
          !validCandleRows(payload.m15Candles,900,60,observedNow) ||
          !validCandleRows(payload.h1Candles,3600,40,observedNow) ||
          !validCandleRows(payload.h4Candles,14400,30,observedNow)) {
        throw new Error("MT5 scalping candle history is incomplete, malformed or non-contiguous.");
      }
      const tick = {
        source: "MT5", broker: brokerCode, accountMode: "DEMO", accountRef,
        login: payload.login, server: payload.server, instrument: payload.instrument,
        bid: payload.bid, ask: payload.ask,
        quoteAsOf: payload.quoteAsOf, receivedAt: payload.receivedAt
      };
      const candles = latestContiguousCandles(payload.m1Candles,60,180);
      const trendCandles = latestContiguousCandles(payload.m5Candles,300,120);
      const contextCandles = {
        M15: latestContiguousCandles(payload.m15Candles,900,60),
        H1: latestContiguousCandles(payload.h1Candles,3600,40),
        H4: latestContiguousCandles(payload.h4Candles,14400,30)
      };
      return {
        broker: "MT5", accountMode: "DEMO", accountRef, instrument: symbol,
        tick, candles, trendCandles, contextCandles,
        asOf: payload.quoteAsOf, receivedAt: payload.receivedAt
      };
    },
    async loadMarketRiskGate(scope, symbol, context = {}) {
      if (scope?.accountMode !== "DEMO") {
        return { accountMode: "DEMO", accountRef: scope?.accountRef || null, instrument: symbol,
          decision: "BLOCK", allowEntries: false, reasons: ["MT5_MARKET_GATE_DEMO_ONLY"], executionAuthorized: false };
      }
      const candidate = context?.analysis || {};
      const tick = context?.tick || {};
      return marketGateEvaluator({
        accountRef: safeAccountRef(scope.accountRef),
        accountMode: "DEMO",
        instrument: symbol,
        direction: candidate.direction,
        confidence: candidate.confidence,
        signalAsOf: candidate.signalAsOf,
        bid: tick.bid,
        ask: tick.ask,
        quoteAsOf: tick.quoteAsOf,
        riskReward: candidate.riskReward,
        now: context?.now ?? now()
      });
    },
    async loadSnapshot(scope) {
      if (!scope || !["DEMO", "REAL"].includes(scope.accountMode)) {
        throw new Error("MT5 account snapshots require an explicit DEMO or REAL account mode.");
      }
      const accountRef = safeAccountRef(scope.accountRef);
      if (!validText(scope.userId)) {
        throw new Error("MT5 account snapshots require the authenticated owner identity.");
      }
      const payload = await request(`/v1/accounts/${encodeURIComponent(accountRef)}/portfolio`);
      if ((payload.userId !== undefined && payload.userId !== scope.userId) ||
          payload.accountRef !== accountRef || payload.accountMode !== scope.accountMode ||
          payload.connected !== true || !validText(payload.quoteSource) ||
          !validText(payload.asOf) || !payload.emergency) {
        throw new Error("MT5 bridge account identity or connection status could not be verified.");
      }
      const asOfMs = Date.parse(payload.asOf);
      const observedNow = now();
      const ageMs = observedNow - asOfMs;
      const providerMaxAge = payload.maxQuoteAgeMs;
      if (!Number.isFinite(asOfMs) || !Number.isFinite(observedNow) ||
          !Number.isSafeInteger(providerMaxAge) || providerMaxAge <= 0 ||
          ageMs < 0 || ageMs > Math.min(providerMaxAge, maxQuoteAgeMs)) {
        throw new Error("MT5 bridge quote timestamp is stale, future-dated or outside the allowed freshness window.");
      }

      const emergency = payload.emergency;
      const heartbeatMs = Date.parse(emergency?.brokerHeartbeatAsOf);
      const heartbeatMaxAge = emergency?.maxBrokerHeartbeatAgeMs;
      const heartbeatAge = observedNow - heartbeatMs;
      if (typeof emergency?.marketDataConnected !== "boolean" ||
          typeof emergency?.brokerConnected !== "boolean" ||
          typeof emergency?.botEnabled !== "boolean" ||
          typeof emergency?.killSwitchActive !== "boolean" ||
          !Number.isFinite(heartbeatMs) ||
          !Number.isSafeInteger(heartbeatMaxAge) || heartbeatMaxAge <= 0 ||
          heartbeatAge < 0 || heartbeatAge > Math.min(heartbeatMaxAge, maxBrokerHeartbeatAgeMs)) {
        throw new Error("MT5 bridge emergency state or broker heartbeat is missing, stale or invalid.");
      }

      let propFirmRisk;
      if (payload.propFirmRisk !== undefined) {
        const checkedRisk = validatePropFirmRiskTelemetry(payload.propFirmRisk, scope, observedNow);
        if (!checkedRisk.ok) throw new Error("MT5 bridge prop-firm risk telemetry rejected: " + checkedRisk.reason);
        propFirmRisk = checkedRisk.telemetry;
      }

      const positions = payload.positions;
      if (!Array.isArray(positions)) throw new Error("MT5 bridge did not return a positions array.");
      const seenPositionTickets = new Set();
      const normalized = positions.map(position => {
        const positionTicket = String(position?.ticket ?? "");
        if (!position || !/^[1-9][0-9]{0,19}$/.test(positionTicket) ||
            seenPositionTickets.has(positionTicket) ||
            !["BOT", "MANUAL"].includes(position.source) ||
            !finite(position.unrealizedProfitUsd) || position.valuationStatus !== "VERIFIED" ||
            position.accountRef !== accountRef || position.accountMode !== scope.accountMode ||
            !validText(position.symbol) || !["BUY", "SELL"].includes(position.direction) ||
            !finite(position.volume) || position.volume <= 0) {
          throw new Error("MT5 position has unverified identity, instrument or USD valuation.");
        }
        seenPositionTickets.add(positionTicket);
        return {
          id: positionTicket,
          brokerPositionId: String(position.ticket),
          userId: scope.userId,
          accountMode: scope.accountMode,
          broker: "MT5",
          accountRef,
          source: position.source,
          status: "OPEN",
          symbol: position.symbol,
          direction: position.direction,
          volume: position.volume,
          entryPrice: finite(position.entryPrice) && position.entryPrice > 0 ? position.entryPrice : null,
          stopLoss: finite(position.stopLoss) && position.stopLoss > 0 ? position.stopLoss : null,
          takeProfit: finite(position.takeProfit) && position.takeProfit > 0 ? position.takeProfit : null,
          stopRiskUsd: position.source === "BOT" && position.stopRiskStatus === "VERIFIED" &&
            finite(position.stopRiskAccountCurrency) && position.stopRiskAccountCurrency >= 0
            ? position.stopRiskAccountCurrency : null,
          stopRiskStatus: position.source === "BOT" ? position.stopRiskStatus : "NOT_APPLICABLE",
          profitUsd: position.unrealizedProfitUsd,
          profitCurrency: "USD"
        };
      });
      const rawPendingOrders = payload.pendingOrders;
      if (!Array.isArray(rawPendingOrders)) {
        throw new Error("MT5 bridge pending-order inventory is missing or invalid; exposure cannot be verified.");
      }
      const seenPendingOrderTickets = new Set();
      const pendingOrders = rawPendingOrders.map(order => {
        const orderTicket = String(order?.ticket ?? "");
        if (!order || !/^[1-9][0-9]{0,19}$/.test(orderTicket) ||
            seenPendingOrderTickets.has(orderTicket) ||
            !["BOT", "MANUAL"].includes(order.source) ||
            order.accountRef !== accountRef || order.accountMode !== scope.accountMode ||
            !validText(order.symbol) || !Number.isInteger(order.orderType) ||
            order.orderType < 2 || order.orderType > 7 ||
            !finite(order.volumeCurrent) || order.volumeCurrent <= 0 ||
            !finite(order.priceOpen) || order.priceOpen <= 0 ||
            !finite(order.stopLoss) || order.stopLoss < 0 ||
            !finite(order.takeProfit) || order.takeProfit < 0) {
          throw new Error("MT5 pending order has unverified identity, type, volume or price.");
        }
        seenPendingOrderTickets.add(orderTicket);
        return {
          id: orderTicket,
          brokerOrderId: String(order.ticket),
          accountMode: scope.accountMode,
          broker: "MT5",
          accountRef,
          source: order.source,
          status: "PENDING",
          symbol: order.symbol,
          orderType: order.orderType,
          volume: order.volumeCurrent,
          price: order.priceOpen,
          stopLoss: order.stopLoss,
          takeProfit: order.takeProfit,
          stopRiskUsd: order.source === "BOT" && order.stopRiskStatus === "VERIFIED" &&
            finite(order.stopRiskAccountCurrency) && order.stopRiskAccountCurrency >= 0
            ? order.stopRiskAccountCurrency : null,
          stopRiskStatus: order.source === "BOT" ? order.stopRiskStatus : "NOT_APPLICABLE"
        };
      });
      return {
        userId: validText(payload.userId) ? payload.userId : null,
        broker: brokerCode,
        accountMode: scope.accountMode,
        accountRef,
        positions: normalized,
        pendingOrders,
        balance: payload.balance,
        equity: payload.equity,
        freeMargin: payload.freeMargin,
        accountCurrency: payload.accountCurrency,
        accountGuardState: payload.accountGuardState || null,
        source: payload.quoteSource,
        asOf: payload.asOf,
        maxAgeMs: Math.min(providerMaxAge, maxQuoteAgeMs),
        emergency,
        ...(propFirmRisk ? { propFirmRisk } : {})
      };
    },

    /**
     * Fetch exact broker symbol rules and a fresh executable quote, then build
     * a DEMO-only intent. This method never submits an order.
     */
    async prepareMarketOrder(scope, order) {
      if (scope?.accountMode !== "DEMO") {
        throw new Error("MT5 order preparation is DEMO-only; REAL order preparation is disabled.");
      }
      const accountRef = safeAccountRef(scope.accountRef);
      if (!validText(order?.symbol)) throw new TypeError("An exact MT5 broker symbol is required.");
      const symbolPath = `/v1/accounts/${encodeURIComponent(accountRef)}/symbols/${encodeURIComponent(order.symbol)}`;
      const [symbolSpec, quote] = await Promise.all([
        request(`${symbolPath}/specification`),
        request(`${symbolPath}/quote`)
      ]);
      const builder = order.riskBudgetAccountCurrency !== undefined
        ? buildMt5RiskSizedMarketOrderIntent
        : buildMt5MarketOrderIntent;
      const intent = builder({
        ...order,
        symbolSpec,
        quote,
        maxQuoteAgeMs: maxExecutionQuoteAgeMs,
        maxSpreadPoints: maxExecutionSpreadPoints,
        now
      });
      return Object.freeze({ ...intent, accountRef, accountMode: "DEMO" });
    },

    /**
     * Build a broker-tick-aligned, risk-sized scalping intent from a fresh
     * MT5 quote. BUY stops round down / targets up; SELL stops round up /
     * targets down so rounding never weakens the protective geometry.
     * This method is DEMO-only and never submits an order.
     */
    async prepareScalpingMarketOrder(scope, order) {
      if (scope?.accountMode !== "DEMO") {
        throw new Error("MT5 scalping order preparation is DEMO-only.");
      }
      const accountRef = safeAccountRef(scope.accountRef);
      if (!validText(order?.symbol) || !["BUY", "SELL"].includes(order?.side) ||
          !finite(order?.stopLoss) || !positive(order.stopLoss) ||
          !finite(order?.takeProfit) || !positive(order.takeProfit) ||
          (order?.requestedVolume !== undefined && !positive(order.requestedVolume)) ||
          !positive(order?.riskBudgetAccountCurrency)) {
        throw new TypeError("Scalping intent requires exact symbol, direction, protective levels and a positive USD risk budget.");
      }
      const symbolPath = `/v1/accounts/${encodeURIComponent(accountRef)}/symbols/${encodeURIComponent(order.symbol)}`;
      const [rawSpec, quote] = await Promise.all([
        request(`${symbolPath}/specification`),
        request(`${symbolPath}/quote`)
      ]);
      const spec = validateMt5SymbolSpec(rawSpec, order.symbol);
      const tick = spec.tradeTickSize;
      const floorTick = price => Number((Math.floor(price / tick + 1e-9) * tick).toFixed(spec.digits));
      const ceilTick = price => Number((Math.ceil(price / tick - 1e-9) * tick).toFixed(spec.digits));
      const stopLoss = order.side === "BUY" ? floorTick(order.stopLoss) : ceilTick(order.stopLoss);
      const takeProfit = order.side === "BUY" ? ceilTick(order.takeProfit) : floorTick(order.takeProfit);
      const intent = buildMt5RiskSizedMarketOrderIntent({
        side: order.side,
        requestedVolume: order.requestedVolume,
        riskBudgetAccountCurrency: order.riskBudgetAccountCurrency,
        accountCurrency: order.accountCurrency || "USD",
        stopLoss,
        takeProfit,
        symbolSpec: spec,
        quote,
        riskBufferPct: 10,
        maxQuoteAgeMs: maxExecutionQuoteAgeMs,
        maxSpreadPoints: maxExecutionSpreadPoints,
        now
      });
      const reward = order.side === "BUY" ? takeProfit - intent.requestedPrice : intent.requestedPrice - takeProfit;
      const risk = Math.abs(intent.requestedPrice - stopLoss);
      const rewardRisk = reward / risk;
      if (!finite(rewardRisk) || rewardRisk < 1.5 || rewardRisk > 3) {
        throw new RangeError("Fresh-quote scalping intent must retain a 1.5R–3R final target.");
      }
      return Object.freeze({
        ...intent,
        accountRef,
        accountMode: "DEMO",
        rewardRisk,
        executionAuthorized: false
      });
    },

    async closePosition(position, { idempotencyKey, reason } = {}) {
      if (!allowDemoClose) {
        throw new Error("MT5 DEMO close requests are disabled until explicit end-to-end validation is enabled.");
      }
      if (position?.broker !== brokerCode || position?.accountMode !== "DEMO" ||
          !/^[1-9][0-9]{0,19}$/.test(String(position.brokerPositionId || "")) || !validText(idempotencyKey) || !validText(reason)) {
        throw new TypeError("Only a validated MT5 DEMO position can be closed.");
      }
      const accountRef = safeAccountRef(position.accountRef);
      const result = await request(
        `/v1/accounts/${encodeURIComponent(accountRef)}/positions/${encodeURIComponent(position.brokerPositionId)}/close`,
        {
          method: "POST",
          idempotencyKey,
          body: {
            accountMode: "DEMO",
            reason,
            expectedPositionSource: position.source
          }
        }
      );
      // An HTTP acknowledgement is not proof that the broker closed the
      // requested position. Only a server reconciliation record bound to the
      // exact account, DEMO mode, ticket and broker deal can be treated as done.
      const evidence = result.reconciliation;
      const reconciled = result.closed === true &&
        evidence?.status === "VERIFIED" &&
        evidence?.accountRef === accountRef &&
        evidence?.accountMode === "DEMO" &&
        String(evidence?.positionTicket ?? "") === String(position.brokerPositionId) &&
        /^[1-9][0-9]{0,19}$/.test(String(evidence?.dealId ?? ""));
      return {
        closed: reconciled,
        status: reconciled ? "RECONCILED" : "RECONCILIATION_REQUIRED",
        brokerDealId: reconciled ? String(evidence.dealId) : null
      };
    }
  };
}

/**
 * Server-side configuration helper. Returns null when MT5 is not provisioned;
 * partial configuration is an error. Never call this from browser code.
 */
export function createMt5BridgeAdapterFromEnv({ env = process.env, ...options } = {}) {
  const baseUrl = env.MT5_BRIDGE_URL;
  const apiToken = env.MT5_BRIDGE_API_TOKEN;
  if (!baseUrl && !apiToken) return null;
  if (!baseUrl || !apiToken) {
    throw new Error("MT5 bridge configuration is incomplete; both server-side URL and API token are required.");
  }
  return createMt5BridgeAdapter({
    ...options,
    baseUrl,
    apiToken,
    allowDemoClose: env.MT5_DEMO_CLOSE_ENABLED === "true"
  });
}


/**
 * Build separately authenticated adapters for each account mode. DEMO and
 * REAL must point to distinct bridge instances and tokens. Legacy
 * MT5_BRIDGE_URL / MT5_BRIDGE_API_TOKEN remain a DEMO-only fallback.
 */
export function createMt5BridgeAdaptersFromEnv({ env = process.env, ...options } = {}) {
  const adapters = {};
  for (const mode of ["DEMO", "REAL"]) {
    const prefix = `MT5_${mode}_BRIDGE_`;
    const baseUrl = env[prefix + "URL"] || (mode === "DEMO" ? env.MT5_BRIDGE_URL : undefined);
    const apiToken = env[prefix + "API_TOKEN"] || (mode === "DEMO" ? env.MT5_BRIDGE_API_TOKEN : undefined);
    if (!baseUrl && !apiToken) continue;
    if (!baseUrl || !apiToken) {
      throw new Error(`MT5 ${mode} bridge configuration is incomplete; both URL and account-specific API token are required.`);
    }
    adapters[mode] = createMt5BridgeAdapter({
      ...options,
      baseUrl,
      apiToken,
      allowDemoClose: mode === "DEMO" && env.MT5_DEMO_CLOSE_ENABLED === "true"
    });
  }
  return Object.freeze(adapters);
}
