const finite = value => typeof value === "number" && Number.isFinite(value);
const positive = value => finite(value) && value > 0;
const validText = value => typeof value === "string" && value.trim().length > 0;

const TRADE_MODES = new Set(["FULL", "LONG_ONLY", "SHORT_ONLY", "CLOSE_ONLY", "DISABLED"]);

function decimalPlaces(value) {
  const text = String(value);
  if (text.includes("e-")) return Number(text.split("e-")[1]);
  return (text.split(".")[1] || "").length;
}

function alignToTick(value, tickSize, tolerance = 1e-7) {
  const units = value / tickSize;
  return Math.abs(units - Math.round(units)) <= tolerance * Math.max(1, Math.abs(units));
}

/**
 * Validate broker-reported MT5 symbol properties. Symbol names are exact:
 * suffixes such as XAUUSD.a or XAUUSDm must be mapped by the bridge explicitly.
 */
export function validateMt5SymbolSpec(spec, requestedSymbol) {
  if (!spec || !validText(requestedSymbol) || spec.symbol !== requestedSymbol ||
      !Number.isInteger(spec.digits) || spec.digits < 0 || spec.digits > 8 ||
      !positive(spec.point) || !positive(spec.tradeTickSize) ||
      !positive(spec.tradeTickValue) || !positive(spec.tradeTickValueLoss) || !positive(spec.contractSize) ||
      !positive(spec.volumeMin) || !positive(spec.volumeMax) ||
      !positive(spec.volumeStep) || spec.volumeMax < spec.volumeMin ||
      spec.volumeStep > spec.volumeMax ||
      !Number.isInteger(spec.stopsLevelPoints) || spec.stopsLevelPoints < 0 ||
      !Number.isInteger(spec.freezeLevelPoints) || spec.freezeLevelPoints < 0 ||
      !TRADE_MODES.has(spec.tradeMode)) {
    throw new TypeError("MT5 symbol specification is incomplete, invalid or for a different broker symbol.");
  }
  if (!alignToTick(spec.tradeTickSize, spec.point) &&
      !alignToTick(spec.point, spec.tradeTickSize)) {
    throw new TypeError("MT5 symbol tick size and point are inconsistent.");
  }
  return Object.freeze({
    symbol: spec.symbol,
    digits: spec.digits,
    point: spec.point,
    tradeTickSize: spec.tradeTickSize,
    tradeTickValue: spec.tradeTickValue,
    tradeTickValueLoss: spec.tradeTickValueLoss,
    contractSize: spec.contractSize,
    volumeMin: spec.volumeMin,
    volumeMax: spec.volumeMax,
    volumeStep: spec.volumeStep,
    stopsLevelPoints: spec.stopsLevelPoints,
    freezeLevelPoints: spec.freezeLevelPoints,
    tradeMode: spec.tradeMode,
    currencyBase: validText(spec.currencyBase) ? spec.currencyBase : null,
    currencyProfit: validText(spec.currencyProfit) ? spec.currencyProfit : null,
    currencyMargin: validText(spec.currencyMargin) ? spec.currencyMargin : null
  });
}

/** Round volume down to the broker's step so risk is never increased by rounding. */
export function normalizeMt5VolumeDown(requestedVolume, spec) {
  if (!positive(requestedVolume) || !spec ||
      !positive(spec.volumeMin) || !positive(spec.volumeMax) || !positive(spec.volumeStep)) {
    throw new TypeError("A positive requested volume and validated MT5 volume rules are required.");
  }
  if (requestedVolume > spec.volumeMax + 1e-10) {
    throw new RangeError("Requested MT5 volume exceeds the broker maximum.");
  }
  const scale = 10 ** Math.min(8, Math.max(
    decimalPlaces(spec.volumeMin), decimalPlaces(spec.volumeStep), decimalPlaces(requestedVolume)
  ));
  const min = Math.round(spec.volumeMin * scale);
  const step = Math.round(spec.volumeStep * scale);
  const requested = Math.floor(requestedVolume * scale + 1e-8);
  const units = Math.floor((requested - min) / step);
  const normalized = (min + Math.max(0, units) * step) / scale;
  if (requested < min || normalized < spec.volumeMin - 1e-10) {
    throw new RangeError("Requested MT5 volume is below the broker minimum.");
  }
  if (normalized > spec.volumeMax + 1e-10) {
    throw new RangeError("Normalized MT5 volume exceeds the broker maximum.");
  }
  return Number(normalized.toFixed(Math.min(8, Math.max(
    decimalPlaces(spec.volumeMin), decimalPlaces(spec.volumeStep)
  ))));
}

/** Validate a broker quote against the exact symbol and a strict local freshness window. */
export function validateMt5ExecutableQuote(quote, {
  symbol,
  maxAgeMs = 1500,
  now = () => Date.now()
} = {}) {
  const observedNow = now();
  const asOfMs = Date.parse(quote?.asOf);
  const ageMs = observedNow - asOfMs;
  if (!quote || quote.symbol !== symbol || !validText(symbol) ||
      !positive(quote.bid) || !positive(quote.ask) || quote.ask < quote.bid ||
      !Number.isSafeInteger(maxAgeMs) || maxAgeMs <= 0 ||
      !finite(observedNow) || !Number.isFinite(asOfMs) ||
      ageMs < 0 || ageMs > maxAgeMs || quote.tradeAllowed !== true) {
    throw new Error("MT5 executable quote is unavailable, stale, future-dated or not tradeable.");
  }
  return Object.freeze({
    symbol,
    bid: quote.bid,
    ask: quote.ask,
    spread: quote.ask - quote.bid,
    asOf: new Date(asOfMs).toISOString(),
    ageMs
  });
}

/**
 * Build a validated market-order intent; this function never sends an order.
 * Broker execution must remain behind a separately authorized server-side bridge.
 */
export function buildMt5MarketOrderIntent({
  side,
  requestedVolume,
  stopLoss,
  takeProfit,
  symbolSpec,
  quote,
  maxQuoteAgeMs = 1500,
  maxSpreadPoints = 0,
  now = () => Date.now()
} = {}) {
  if (!["BUY", "SELL"].includes(side)) throw new TypeError("MT5 order side must be BUY or SELL.");
  const spec = validateMt5SymbolSpec(symbolSpec, symbolSpec?.symbol);
  if (spec.tradeMode === "DISABLED" || spec.tradeMode === "CLOSE_ONLY" ||
      (spec.tradeMode === "LONG_ONLY" && side !== "BUY") ||
      (spec.tradeMode === "SHORT_ONLY" && side !== "SELL")) {
    throw new Error("MT5 symbol trade mode does not permit this entry direction.");
  }
  if (!finite(maxSpreadPoints) || maxSpreadPoints < 0) {
    throw new TypeError("A non-negative maximum spread in points is required.");
  }
  const liveQuote = validateMt5ExecutableQuote(quote, {
    symbol: spec.symbol, maxAgeMs: maxQuoteAgeMs, now
  });
  const spreadPoints = liveQuote.spread / spec.point;
  if (spreadPoints > maxSpreadPoints) {
    throw new Error("MT5 spread exceeds the configured entry limit.");
  }
  const volume = normalizeMt5VolumeDown(requestedVolume, spec);
  const price = side === "BUY" ? liveQuote.ask : liveQuote.bid;
  const minimumDistance = spec.stopsLevelPoints * spec.point;
  const epsilon = spec.point * 1e-7;

  if (!positive(stopLoss) || !positive(takeProfit) ||
      !alignToTick(stopLoss, spec.tradeTickSize) ||
      !alignToTick(takeProfit, spec.tradeTickSize)) {
    throw new TypeError("MT5 stop-loss and take-profit must be positive broker tick-aligned prices.");
  }
  if (side === "BUY") {
    if (!(stopLoss < liveQuote.bid && takeProfit > liveQuote.ask) ||
        liveQuote.bid - stopLoss + epsilon < minimumDistance ||
        takeProfit - liveQuote.ask + epsilon < minimumDistance) {
      throw new RangeError("BUY protective stops violate MT5 direction or minimum stop-distance rules.");
    }
  } else if (!(stopLoss > liveQuote.ask && takeProfit < liveQuote.bid) ||
      stopLoss - liveQuote.ask + epsilon < minimumDistance ||
      liveQuote.bid - takeProfit + epsilon < minimumDistance) {
    throw new RangeError("SELL protective stops violate MT5 direction or minimum stop-distance rules.");
  }

  return Object.freeze({
    broker: "MT5",
    symbol: spec.symbol,
    side,
    volume,
    orderType: "MARKET",
    requestedPrice: price,
    stopLoss,
    takeProfit,
    quoteAsOf: liveQuote.asOf,
    quoteAgeMs: liveQuote.ageMs,
    spreadPoints,
    requiresBrokerRevalidation: true,
    executionAuthorized: false
  });
}


/**
 * Size a position from broker tick value and a hard account-currency risk
 * budget. Tick value is taken from the logged-in MT5 terminal (per lot, in
 * account currency); non-USD accounts are blocked until the platform has a
 * separately verified conversion path for its USD-denominated risk limits.
 */
export function calculateMt5RiskSizedVolume({
  riskBudgetAccountCurrency,
  accountCurrency,
  symbolSpec,
  entryPrice,
  stopLoss,
  riskBufferPct = 10
} = {}) {
  const spec = validateMt5SymbolSpec(symbolSpec, symbolSpec?.symbol);
  if (accountCurrency !== "USD") {
    throw new Error("MT5 risk sizing currently requires a USD account; account-currency conversion is not verified.");
  }
  if (!positive(riskBudgetAccountCurrency) || !positive(entryPrice) ||
      !positive(stopLoss) || !alignToTick(entryPrice, spec.tradeTickSize) ||
      !alignToTick(stopLoss, spec.tradeTickSize) ||
      !finite(riskBufferPct) || riskBufferPct < 0 || riskBufferPct > 50) {
    throw new TypeError("A positive USD risk budget, tick-aligned entry/stop and a 0–50% risk buffer are required.");
  }
  const stopDistance = Math.abs(entryPrice - stopLoss);
  if (!positive(stopDistance)) throw new RangeError("MT5 stop distance must be greater than zero.");
  const riskPerLotAccountCurrency =
    (stopDistance / spec.tradeTickSize) * spec.tradeTickValueLoss;
  if (!positive(riskPerLotAccountCurrency)) {
    throw new Error("MT5 broker tick value cannot establish monetary risk.");
  }
  const rawVolume = riskBudgetAccountCurrency /
    (riskPerLotAccountCurrency * (1 + riskBufferPct / 100));
  const volume = normalizeMt5VolumeDown(rawVolume, spec);
  const estimatedLossAccountCurrency = riskPerLotAccountCurrency * volume;
  const bufferedLossAccountCurrency =
    estimatedLossAccountCurrency * (1 + riskBufferPct / 100);
  if (bufferedLossAccountCurrency > riskBudgetAccountCurrency + 1e-8) {
    throw new Error("Normalized MT5 volume exceeds the configured risk budget.");
  }
  return Object.freeze({
    volume,
    accountCurrency: "USD",
    riskBudgetAccountCurrency,
    riskPerLotAccountCurrency,
    estimatedLossAccountCurrency,
    bufferedLossAccountCurrency,
    riskBufferPct,
    stopDistance,
    stopDistanceTicks: stopDistance / spec.tradeTickSize
  });
}

/** Build a non-executable, broker-validated market intent sized to a USD risk cap. */
export function buildMt5RiskSizedMarketOrderIntent({
  side,
  riskBudgetAccountCurrency,
  requestedVolume,
  accountCurrency,
  stopLoss,
  takeProfit,
  symbolSpec,
  quote,
  riskBufferPct = 10,
  maxQuoteAgeMs = 1500,
  maxSpreadPoints = 0,
  now = () => Date.now()
} = {}) {
  if (!["BUY", "SELL"].includes(side)) throw new TypeError("MT5 order side must be BUY or SELL.");
  const spec = validateMt5SymbolSpec(symbolSpec, symbolSpec?.symbol);
  const liveQuote = validateMt5ExecutableQuote(quote, {
    symbol: spec.symbol, maxAgeMs: maxQuoteAgeMs, now
  });
  const entryPrice = side === "BUY" ? liveQuote.ask : liveQuote.bid;
  const risk = calculateMt5RiskSizedVolume({
    riskBudgetAccountCurrency,
    accountCurrency,
    symbolSpec: spec,
    entryPrice,
    stopLoss,
    riskBufferPct
  });
  let volume = risk.volume;
  let estimatedLossAccountCurrency = risk.estimatedLossAccountCurrency;
  let bufferedLossAccountCurrency = risk.bufferedLossAccountCurrency;
  if (requestedVolume !== undefined) {
    if (!positive(requestedVolume)) {
      throw new TypeError("A manually entered positive MT5 lot size is required.");
    }
    const brokerAlignedVolume = normalizeMt5VolumeDown(requestedVolume, spec);
    if (Math.abs(brokerAlignedVolume - requestedVolume) > 1e-8) {
      throw new RangeError("Entered lot size must match the broker's exact volume step; it will not be silently changed.");
    }
    volume = requestedVolume;
    estimatedLossAccountCurrency = risk.riskPerLotAccountCurrency * volume;
    bufferedLossAccountCurrency = estimatedLossAccountCurrency * (1 + riskBufferPct / 100);
    if (bufferedLossAccountCurrency > riskBudgetAccountCurrency + 1e-8) {
      throw new RangeError("Entered lot size exceeds the 0.25% account risk budget for this stop distance.");
    }
  }
  const intent = buildMt5MarketOrderIntent({
    side,
    requestedVolume: volume,
    stopLoss,
    takeProfit,
    symbolSpec: spec,
    quote,
    maxQuoteAgeMs,
    maxSpreadPoints,
    now
  });
  return Object.freeze({
    ...intent,
    riskBudgetAccountCurrency,
    estimatedLossAccountCurrency,
    bufferedLossAccountCurrency,
    riskBufferPct,
    accountCurrency: "USD"
  });
}
