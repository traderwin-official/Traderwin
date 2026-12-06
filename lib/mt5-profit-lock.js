const finite = value => typeof value === "number" && Number.isFinite(value);
const positive = value => finite(value) && value > 0;
const DIRECTIONS = new Set(["BUY", "SELL"]);
function floorToTick(value, tickSize) { return Number((Math.floor(value / tickSize + 1e-9) * tickSize).toPrecision(12)); }
function ceilToTick(value, tickSize) { return Number((Math.ceil(value / tickSize - 1e-9) * tickSize).toPrecision(12)); }

/**
 * Calculates a per-position 70% price-movement profit lock.
 * This is a sidecar stop manager: it never changes TP, entry, volume or trade direction.
 * Call only for a bot-owned open MT5 position, using broker-reported direction and live quotes.
 */
export function calculateMt5ProfitLock({
  direction, entryPrice, takeProfit, bid, ask, currentStopLoss = 0,
  tickSize, point, stopsLevelPoints = 0, freezeLevelPoints = 0, lockPct = 70
} = {}) {
  const validTarget = direction === "BUY"
    ? positive(takeProfit) && takeProfit > entryPrice
    : positive(takeProfit) && takeProfit < entryPrice;
  const validExistingStop = direction === "BUY"
    ? currentStopLoss === 0 || (positive(currentStopLoss) && currentStopLoss < takeProfit && currentStopLoss < bid)
    : currentStopLoss === 0 || (positive(currentStopLoss) && currentStopLoss > takeProfit && currentStopLoss > ask);
  if (!DIRECTIONS.has(direction) || !positive(entryPrice) || !validTarget ||
      !positive(bid) || !positive(ask) || ask < bid ||
      !positive(tickSize) || !positive(point) ||
      !finite(currentStopLoss) || currentStopLoss < 0 || !validExistingStop ||
      !Number.isInteger(stopsLevelPoints) || stopsLevelPoints < 0 ||
      !Number.isInteger(freezeLevelPoints) || freezeLevelPoints < 0 ||
      !finite(lockPct) || lockPct <= 0 || lockPct >= 100) {
    throw new TypeError("A valid MT5 direction, entry, directional take-profit, quote, tick rules and lock percentage are required.");
  }

  const markPrice = direction === "BUY" ? bid : ask;
  const favorableMove = direction === "BUY" ? markPrice - entryPrice : entryPrice - markPrice;
  if (favorableMove <= 0) return Object.freeze({
    status: "NOT_PROFITABLE", direction, markPrice, favorableMove,
    takeProfit, proposedStopLoss: null
  });

  const rawStop = direction === "BUY"
    ? entryPrice + favorableMove * lockPct / 100
    : entryPrice - favorableMove * lockPct / 100;
  const proposedStopLoss = direction === "BUY"
    ? floorToTick(rawStop, tickSize)
    : ceilToTick(rawStop, tickSize);

  // Hard invariant: the protective SL must remain strictly between entry and TP.
  const betweenEntryAndTarget = direction === "BUY"
    ? proposedStopLoss > entryPrice && proposedStopLoss < takeProfit
    : proposedStopLoss < entryPrice && proposedStopLoss > takeProfit;
  if (!betweenEntryAndTarget) return Object.freeze({
    status: "TARGET_BOUNDARY_BLOCK", direction, markPrice, favorableMove,
    takeProfit, proposedStopLoss, currentStopLoss
  });

  const minimumDistance = Math.max(stopsLevelPoints, freezeLevelPoints) * point;
  const brokerSafe = direction === "BUY"
    ? proposedStopLoss <= bid - minimumDistance + point * 1e-7
    : proposedStopLoss >= ask + minimumDistance - point * 1e-7;
  if (!brokerSafe) return Object.freeze({
    status: "WAIT_BROKER_DISTANCE", direction, markPrice, favorableMove,
    takeProfit, proposedStopLoss, currentStopLoss,
    lockedMove: Math.abs(proposedStopLoss - entryPrice)
  });

  const improves = direction === "BUY"
    ? currentStopLoss === 0 || proposedStopLoss > currentStopLoss + tickSize * 1e-7
    : currentStopLoss === 0 || proposedStopLoss < currentStopLoss - tickSize * 1e-7;
  if (!improves) return Object.freeze({
    status: "UNCHANGED", direction, markPrice, favorableMove, takeProfit,
    proposedStopLoss: currentStopLoss, currentStopLoss,
    lockedMove: Math.abs(currentStopLoss - entryPrice)
  });
  return Object.freeze({
    status: "MODIFY_REQUIRED", direction, markPrice, favorableMove, takeProfit,
    proposedStopLoss, currentStopLoss,
    lockedMove: Math.abs(proposedStopLoss - entryPrice), lockPct
  });
}
