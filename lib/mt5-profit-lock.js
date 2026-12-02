const finite = value => typeof value === "number" && Number.isFinite(value);
const positive = value => finite(value) && value > 0;
const DIRECTIONS = new Set(["BUY", "SELL"]);
function floorToTick(value, tickSize) { return Number((Math.floor(value / tickSize + 1e-9) * tickSize).toPrecision(12)); }
function ceilToTick(value, tickSize) { return Number((Math.ceil(value / tickSize - 1e-9) * tickSize).toPrecision(12)); }

/** Calculate a monotonic broker-position profit lock; direction comes from MT5, not strategy inference. */
export function calculateMt5ProfitLock({
  direction, entryPrice, bid, ask, currentStopLoss = 0,
  tickSize, point, stopsLevelPoints = 0, lockPct = 70
} = {}) {
  if (!DIRECTIONS.has(direction) || !positive(entryPrice) ||
      !positive(bid) || !positive(ask) || ask < bid ||
      !positive(tickSize) || !positive(point) ||
      !finite(currentStopLoss) || currentStopLoss < 0 ||
      !Number.isInteger(stopsLevelPoints) || stopsLevelPoints < 0 ||
      !finite(lockPct) || lockPct <= 0 || lockPct >= 100) {
    throw new TypeError("A valid broker position direction, prices, tick rules and profit-lock percentage are required.");
  }
  const markPrice = direction === "BUY" ? bid : ask;
  const favorableMove = direction === "BUY" ? markPrice - entryPrice : entryPrice - markPrice;
  if (favorableMove <= 0) return Object.freeze({ status: "NOT_PROFITABLE", direction, markPrice, favorableMove, proposedStopLoss: null });

  const rawStop = direction === "BUY"
    ? entryPrice + favorableMove * lockPct / 100
    : entryPrice - favorableMove * lockPct / 100;
  const proposedStopLoss = direction === "BUY"
    ? floorToTick(rawStop, tickSize)
    : ceilToTick(rawStop, tickSize);
  const minimumDistance = stopsLevelPoints * point;
  const brokerSafe = direction === "BUY"
    ? proposedStopLoss <= bid - minimumDistance + point * 1e-7
    : proposedStopLoss >= ask + minimumDistance - point * 1e-7;
  if (!brokerSafe) return Object.freeze({
    status: "WAIT_BROKER_DISTANCE", direction, markPrice, favorableMove,
    proposedStopLoss, currentStopLoss, lockedMove: Math.abs(proposedStopLoss - entryPrice)
  });

  const improves = direction === "BUY"
    ? currentStopLoss === 0 || proposedStopLoss > currentStopLoss + tickSize * 1e-7
    : currentStopLoss === 0 || proposedStopLoss < currentStopLoss - tickSize * 1e-7;
  if (!improves) return Object.freeze({
    status: "UNCHANGED", direction, markPrice, favorableMove,
    proposedStopLoss: currentStopLoss, currentStopLoss,
    lockedMove: Math.abs(currentStopLoss - entryPrice)
  });
  return Object.freeze({
    status: "MODIFY_REQUIRED", direction, markPrice, favorableMove,
    proposedStopLoss, currentStopLoss,
    lockedMove: Math.abs(proposedStopLoss - entryPrice), lockPct
  });
}
