const finite = Number.isFinite;
const MIN_CANDLES = 35;

function validateCandles(candles) {
  if (!Array.isArray(candles) || candles.length < MIN_CANDLES) {
    throw new RangeError(`At least ${MIN_CANDLES} completed candles are required for structure analysis.`);
  }
  for (const candle of candles) {
    if (!candle || ![candle.open, candle.high, candle.low, candle.close].every(finite) ||
        candle.low <= 0 || candle.high < candle.low ||
        candle.open < candle.low || candle.open > candle.high ||
        candle.close < candle.low || candle.close > candle.high) {
      throw new RangeError("Invalid OHLC candle supplied to structure analysis.");
    }
  }
}

function confirmedPivots(candles, side, left = 2, right = 2) {
  const field = side === "HIGH" ? "high" : "low";
  const pivots = [];
  for (let index = left; index < candles.length - right; index += 1) {
    const value = candles[index][field];
    let confirmed = true;
    for (let offset = index - left; offset <= index + right; offset += 1) {
      if (offset === index) continue;
      if (side === "HIGH" ? candles[offset].high >= value : candles[offset].low <= value) {
        confirmed = false;
        break;
      }
    }
    if (confirmed) pivots.push({ price: value, index, epoch: candles[index].epoch ?? null });
  }
  return pivots;
}

function classifyStructure(highs, lows) {
  if (highs.length < 2 || lows.length < 2) return "UNCONFIRMED";
  const [previousHigh, latestHigh] = highs.slice(-2);
  const [previousLow, latestLow] = lows.slice(-2);
  const higherHigh = latestHigh.price > previousHigh.price;
  const higherLow = latestLow.price > previousLow.price;
  const lowerHigh = latestHigh.price < previousHigh.price;
  const lowerLow = latestLow.price < previousLow.price;
  if (higherHigh && higherLow) return "BULLISH";
  if (lowerHigh && lowerLow) return "BEARISH";
  return "RANGING / MIXED";
}

function latestFairValueGap(candles) {
  const start = Math.max(2, candles.length - 40);
  for (let index = candles.length - 1; index >= start; index -= 1) {
    const first = candles[index - 2];
    const third = candles[index];
    let gap = null;
    if (third.low > first.high) {
      gap = { direction: "BULLISH", lower: first.high, upper: third.low, formedAtIndex: index };
    } else if (third.high < first.low) {
      gap = { direction: "BEARISH", lower: third.high, upper: first.low, formedAtIndex: index };
    }
    if (!gap) continue;
    const later = candles.slice(index + 1);
    const fullyMitigated = gap.direction === "BULLISH"
      ? later.some(candle => candle.low <= gap.lower)
      : later.some(candle => candle.high >= gap.upper);
    const price = candles.at(-1).close;
    return {
      direction: gap.direction,
      lower: Number(gap.lower.toFixed(8)),
      upper: Number(gap.upper.toFixed(8)),
      status: fullyMitigated ? "MITIGATED" : "ACTIVE",
      priceInside: !fullyMitigated && price >= gap.lower && price <= gap.upper,
      distanceToPrice: Number((price < gap.lower ? gap.lower - price : price > gap.upper ? price - gap.upper : 0).toFixed(8)),
      formedAtIndex: gap.formedAtIndex
    };
  }
  return { direction: "NONE", lower: null, upper: null, status: "NOT_FOUND", priceInside: false, distanceToPrice: null };
}

/** Descriptive Smart Money Concepts context from completed OHLC candles only. */
export function analyseMarketStructure(candles) {
  validateCandles(candles);
  const highs = confirmedPivots(candles, "HIGH");
  const lows = confirmedPivots(candles, "LOW");
  const direction = classifyStructure(highs, lows);
  const last = candles.at(-1);
  const previous = candles.slice(0, -1);
  const priorHighs = confirmedPivots(previous, "HIGH");
  const priorLows = confirmedPivots(previous, "LOW");
  const protectedHighPivot = direction === "BEARISH" ? highs.at(-1) || null : null;
  const protectedLowPivot = direction === "BULLISH" ? lows.at(-1) || null : null;
  const protectedHigh = protectedHighPivot?.price ?? null;
  const protectedLow = protectedLowPivot?.price ?? null;
  const brokenHigh = priorHighs.at(-1) || null;
  const brokenLow = priorLows.at(-1) || null;
  const bullishBreak = Boolean(brokenHigh && last.close > brokenHigh.price);
  const bearishBreak = Boolean(brokenLow && last.close < brokenLow.price);
  const event = bullishBreak
    ? direction === "BEARISH" ? "BULLISH CHOCH" : direction === "BULLISH" ? "BULLISH BOS" : direction === "UNCONFIRMED" ? "BULLISH BREAK (STRUCTURE UNCONFIRMED)" : "BULLISH BREAK (MIXED STRUCTURE)"
    : bearishBreak
      ? direction === "BULLISH" ? "BEARISH CHOCH" : direction === "BEARISH" ? "BEARISH BOS" : direction === "UNCONFIRMED" ? "BEARISH BREAK (STRUCTURE UNCONFIRMED)" : "BEARISH BREAK (MIXED STRUCTURE)"
      : "NO NEW BOS / CHOCH";
  const sweepHigh = Boolean(brokenHigh && last.high > brokenHigh.price && last.close < brokenHigh.price);
  const sweepLow = Boolean(brokenLow && last.low < brokenLow.price && last.close > brokenLow.price);
  const protectedHighBreach = protectedHighPivot
    ? candles.slice(protectedHighPivot.index + 1).find(candle => candle.close > protectedHigh) || null : null;
  const protectedLowBreach = protectedLowPivot
    ? candles.slice(protectedLowPivot.index + 1).find(candle => candle.close < protectedLow) || null : null;
  const protectedBreach = protectedHighBreach || protectedLowBreach;
  const protectedStatus = protectedHighPivot || protectedLowPivot
    ? protectedBreach ? "BROKEN" : "INTACT"
    : "NOT_ESTABLISHED";
  return {
    methodology: "CONFIRMED_PIVOT_OHLC_V1",
    candleCount: candles.length,
    latestClosedCandle: { epoch: last.epoch ?? null, close: last.close },
    structuralDirection: direction,
    lastHistoricalEvent: event,
    latestSwingHigh: highs.at(-1)?.price ?? null,
    latestSwingLow: lows.at(-1)?.price ?? null,
    protectedHigh,
    protectedLow,
    protectedLevelStatus: protectedStatus,
    liquidity: sweepHigh && sweepLow ? "BOTH_SIDE_SWEEP" : sweepHigh ? "BUY_SIDE_SWEEP" : sweepLow ? "SELL_SIDE_SWEEP" : "NO_CONFIRMED_SWEEP",
    protectedLevelBrokenAt: protectedBreach?.epoch ?? null,
    currentSwingBreak: bullishBreak ? "BULLISH BREAK" : bearishBreak ? "BEARISH BREAK" : "NONE",
    fairValueGap: latestFairValueGap(candles),
    limitations: [
      "Pivots are confirmed only after two candles on the right; levels can therefore lag.",
      "A wick-and-reclaim is a price-action proxy, not proof of resting institutional orders.",
      "FVGs are three-candle price gaps; they are not guaranteed to be revisited.",
      "Structure context cannot override the market-intelligence WAIT gate."
    ],
    executionAuthorized: false
  };
}
