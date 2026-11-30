const finite = Number.isFinite;

const unavailable = (status, reason) => ({
  status, entry: null, stopLoss: null, takeProfit1: null, takeProfit2: null,
  takeProfit3: null, riskReward1: null, riskReward2: null, riskReward3: null,
  ...(reason ? { reason } : {})
});

export function buildAnalystTradePlan({ direction, quote, atr, instrument, timeframe, now = Date.now(), maxQuoteAgeMs = 30000 } = {}) {
  const side = String(direction || "").toUpperCase();
  if (!["BUY", "SELL"].includes(side)) return unavailable("NO_DIRECTIONAL_SETUP", "WAIT: no confirmed BUY or SELL direction.");
  const stamp = Date.parse(quote?.quoteAsOf || "");
  const bid = Number(quote?.bid), ask = Number(quote?.ask), volatility = Number(atr);
  if (quote?.source !== "DERIV" || !quote.providerSymbol ||
      !finite(stamp) || !finite(now) || !finite(maxQuoteAgeMs) || maxQuoteAgeMs <= 0 ||
      now - stamp < 0 || now - stamp > maxQuoteAgeMs ||
      !finite(bid) || !finite(ask) || bid <= 0 || ask < bid ||
      !finite(volatility) || volatility <= 0 ||
      !/^[A-Z0-9_]{2,24}$/.test(String(instrument || ""))) {
    return unavailable("UNAVAILABLE", "A fresh verified Deriv bid and ask plus valid ATR are required. Last-price quotes are not substituted.");
  }
  const entry = side === "BUY" ? ask : bid;
  const riskDistance = volatility * 1.5;
  const stopLoss = side === "BUY" ? entry - riskDistance : entry + riskDistance;
  const takeProfit1 = side === "BUY" ? entry + riskDistance * 1.5 : entry - riskDistance * 1.5;
  const takeProfit2 = side === "BUY" ? entry + riskDistance * 2 : entry - riskDistance * 2;
  const takeProfit3 = side === "BUY" ? entry + riskDistance * 3 : entry - riskDistance * 3;
  if (![entry, stopLoss, takeProfit1, takeProfit2, takeProfit3].every(value => finite(value) && value > 0) ||
      (side === "BUY" && !(stopLoss < entry && takeProfit1 > entry && takeProfit2 > takeProfit1 && takeProfit3 > takeProfit2)) ||
      (side === "SELL" && !(stopLoss > entry && takeProfit1 < entry && takeProfit2 < takeProfit1 && takeProfit3 < takeProfit2))) {
    return unavailable("UNAVAILABLE", "The proposed levels failed directional validation.");
  }
  return {
    status: "INDICATIVE_ONLY",
    instrument: String(instrument).toUpperCase(),
    timeframe: String(timeframe || "").toUpperCase(),
    direction: side,
    entry,
    stopLoss,
    takeProfit1,
    takeProfit2,
    takeProfit3,
    riskDistance,
    riskReward1: 1.5,
    riskReward2: 2,
    riskReward3: 3,
    quoteSource: "DERIV",
    quoteAsOf: quote.quoteAsOf,
    entrySide: side === "BUY" ? "ASK" : "BID",
    disclaimer: "Indicative research levels from the current bid/ask and ATR. Not an executable broker quote or an instruction to trade."
  };
}
