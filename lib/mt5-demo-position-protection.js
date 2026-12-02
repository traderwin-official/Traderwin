import { calculateMt5ProfitLock } from "./mt5-profit-lock.js";

const finite = value => typeof value === "number" && Number.isFinite(value);
const positive = value => finite(value) && value > 0;

/**
 * Builds independent protection decisions for every verified Young Tiger DEMO
 * position. This is deliberately a planner only: it never submits broker
 * modifications and never mutates the strategy engine or supplied snapshots.
 *
 * Positions are not truncated to 15: the 15-position limit is an entry gate,
 * while every already-open bot-owned position must continue to be protected.
 */
export function planMt5DemoPositionProtection({
  accountRef,
  accountMode,
  botMagicNumber,
  positions,
  quotesBySymbol,
  nowMs = Date.now(),
  maxQuoteAgeMs = 3000,
  lockPct = 70
} = {}) {
  if (typeof accountRef !== "string" || !accountRef.trim() ||
      accountMode !== "DEMO" ||
      !Number.isSafeInteger(botMagicNumber) || botMagicNumber <= 0 ||
      !Array.isArray(positions) ||
      !quotesBySymbol || typeof quotesBySymbol !== "object" || Array.isArray(quotesBySymbol) ||
      !finite(nowMs) || !Number.isInteger(maxQuoteAgeMs) || maxQuoteAgeMs < 1) {
    throw new TypeError("A verified DEMO account, bot magic number, positions and quote map are required.");
  }

  const ticketCounts = new Map();
  for (const position of positions) {
    const ticket = String(position?.ticket ?? "");
    if (ticket) ticketCounts.set(ticket, (ticketCounts.get(ticket) || 0) + 1);
  }

  const decisions = positions.map(position => {
    const ticket = String(position?.ticket ?? "");
    if (!/^[1-9]\\d*$/.test(ticket)) {
      return Object.freeze({ ticket, status: "POSITION_ID_INVALID" });
    }
    if (ticketCounts.get(ticket) !== 1) {
      return Object.freeze({ ticket, status: "DUPLICATE_POSITION_TICKET" });
    }
    if (position.accountRef !== accountRef || position.accountMode !== "DEMO") {
      return Object.freeze({ ticket, status: "IDENTITY_MISMATCH" });
    }
    if (Number(position.magic) !== botMagicNumber) {
      return Object.freeze({ ticket, status: "MANUAL_POSITION_SKIPPED" });
    }

    const quote = quotesBySymbol[position.symbol];
    if (!quote || !positive(quote.bid) || !positive(quote.ask) || quote.ask < quote.bid ||
        !finite(quote.timestampMs) || nowMs - quote.timestampMs < 0 ||
        nowMs - quote.timestampMs > maxQuoteAgeMs) {
      return Object.freeze({ ticket, status: "STALE_OR_MISSING_QUOTE" });
    }
    if (!positive(position.entryPrice) || !positive(position.takeProfit) ||
        !finite(position.stopLoss) || position.stopLoss < 0 ||
        !["BUY", "SELL"].includes(position.direction) ||
        !positive(quote.tickSize) || !positive(quote.point) ||
        !Number.isInteger(quote.stopsLevelPoints) || quote.stopsLevelPoints < 0 ||
        !Number.isInteger(quote.freezeLevelPoints) || quote.freezeLevelPoints < 0) {
      return Object.freeze({ ticket, status: "POSITION_OR_SPECIFICATION_INVALID" });
    }

    try {
      const calculation = calculateMt5ProfitLock({
        direction: position.direction,
        entryPrice: position.entryPrice,
        takeProfit: position.takeProfit,
        bid: quote.bid,
        ask: quote.ask,
        currentStopLoss: position.stopLoss,
        tickSize: quote.tickSize,
        point: quote.point,
        stopsLevelPoints: quote.stopsLevelPoints,
        freezeLevelPoints: quote.freezeLevelPoints,
        lockPct
      });
      return Object.freeze({
        ticket,
        symbol: position.symbol,
        status: calculation.status,
        currentStopLoss: position.stopLoss,
        proposedStopLoss: calculation.proposedStopLoss,
        takeProfit: position.takeProfit,
        calculation
      });
    } catch {
      return Object.freeze({ ticket, status: "POSITION_OR_SPECIFICATION_INVALID" });
    }
  });

  return Object.freeze({
    accountRef,
    accountMode: "DEMO",
    decisions: Object.freeze(decisions),
    modifyRequired: decisions.filter(item => item.status === "MODIFY_REQUIRED").length,
    skipped: decisions.filter(item => item.status !== "MODIFY_REQUIRED").length
  });
}
