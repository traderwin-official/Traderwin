const TICKET_RE = /^[0-9]{1,20}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const positive = value => typeof value === "number" && Number.isFinite(value) && value > 0;
const nonNegative = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
const closeEnough = (a, b, tolerance = 1e-8) =>
  Number.isFinite(a) && Number.isFinite(b) &&
  Math.abs(a - b) <= Math.max(tolerance, Math.abs(b) * 1e-10);

function validSnapshot(snapshot, accountRef, nowMs, maxAgeMs) {
  if (!snapshot || snapshot.accountRef !== accountRef ||
      snapshot.accountMode !== "DEMO" ||
      !Array.isArray(snapshot.positions) ||
      !Array.isArray(snapshot.recentDeals)) return false;
  const timestamp = Date.parse(snapshot.timestamp);
  return Number.isFinite(timestamp) && timestamp <= nowMs &&
    nowMs - timestamp <= maxAgeMs;
}

function selectedDeals(snapshot, tickets) {
  if (!Array.isArray(tickets) || tickets.length < 1 || tickets.length > 100) return null;
  const normalized = tickets.map(value => String(value));
  if (normalized.some(value => !TICKET_RE.test(value)) ||
      new Set(normalized).size !== normalized.length) return null;
  const byTicket = new Map();
  const counts = new Map();
  for (const deal of snapshot.recentDeals) {
    const ticket = String(deal?.ticket ?? "");
    if (!TICKET_RE.test(ticket)) continue;
    counts.set(ticket, (counts.get(ticket) || 0) + 1);
    byTicket.set(ticket, deal);
  }
  // A duplicated broker deal ID makes the snapshot ambiguous. Never select
  // whichever duplicate happened to appear last in the response.
  if (normalized.some(ticket => counts.get(ticket) !== 1)) return null;
  const deals = normalized.map(ticket => byTicket.get(ticket));
  return deals.every(Boolean) ? deals : null;
}

/**
 * Verify a terminal APPLIED claim against a fresh authenticated terminal-reported MT5 snapshot.
 * This is deliberately fail-closed: missing/truncated deal history means WAIT,
 * never a successful execution acknowledgement.
 */
export function verifyMt5BrokerExecutionEvidence({
  accountRef, commandType, evidence, intent, snapshot, botMagicNumber, nowMs = Date.now(), maxAgeMs = 5000
} = {}) {
  if (typeof accountRef !== "string" || !UUID_RE.test(accountRef)) {
    throw new TypeError("MT5 broker evidence account reference is invalid.");
  }
  if (!Number.isSafeInteger(botMagicNumber) || botMagicNumber <= 0 ||
      !Number.isFinite(nowMs) || !Number.isFinite(maxAgeMs) || maxAgeMs < 1 ||
      !validSnapshot(snapshot, accountRef, nowMs, maxAgeMs)) {
    throw new TypeError("Fresh owner-matched DEMO broker snapshot is required to verify MT5 execution.");
  }
  if (!evidence || evidence.terminalStatus !== "CONFIRMED" ||
      evidence.brokerConfirmed !== true) {
    throw new TypeError("Terminal and broker confirmation are required.");
  }

  if (commandType === "PLACE_MARKET_ORDER") {
    // The intent must come from the immutable server-side request ledger, not
    // from terminal acknowledgement fields. This binds broker evidence to the
    // exact symbol, side, requested size and protective levels originally sent.
    if (!intent || typeof intent.symbol !== "string" || intent.symbol.trim().length === 0 ||
        !["BUY", "SELL"].includes(intent.direction) ||
        !positive(intent.requestedVolume) ||
        !positive(intent.expectedPrice) ||
        !positive(intent.stopLoss) || !positive(intent.takeProfit) ||
        (intent.direction === "BUY"
          ? !(intent.stopLoss < intent.takeProfit)
          : !(intent.stopLoss > intent.takeProfit)) ||
        evidence.symbol !== intent.symbol ||
        evidence.direction !== intent.direction ||
        !TICKET_RE.test(String(evidence.brokerOrderId || "")) ||
        !positive(evidence.filledVolume) ||
        evidence.filledVolume > intent.requestedVolume + 1e-8 ||
        !positive(evidence.averageFillPrice)) {
      throw new TypeError("Market-order evidence does not match the immutable broker order intent.");
    }
    const deals = selectedDeals(snapshot, evidence.brokerDealTickets);
    const expectedDealType = intent.direction === "BUY" ? 0 : 1;
    const positionIds = new Set((deals || []).map(deal => String(deal.positionId || "")));
    if (!deals || positionIds.size !== 1 || positionIds.has("") ||
        deals.some(deal =>
          String(deal.orderTicket) !== String(evidence.brokerOrderId) ||
          String(deal.symbol) !== intent.symbol ||
          Number(deal.dealType) !== expectedDealType ||
          Number(deal.magic) !== botMagicNumber ||
          deal.entryType !== 0 ||
          !positive(deal.volume) || !positive(deal.price))) {
      throw new TypeError("Broker fill deals do not corroborate the requested symbol, side, ownership and MT5 order.");
    }
    const volume = deals.reduce((sum, deal) => sum + deal.volume, 0);
    const average = deals.reduce((sum, deal) => sum + deal.volume * deal.price, 0) / volume;
    if (!closeEnough(volume, evidence.filledVolume, 1e-7) ||
        !closeEnough(average, evidence.averageFillPrice, 1e-7)) {
      throw new TypeError("Broker fill volume or average price does not match the reported MT5 execution.");
    }
    const symbolSpec = Array.isArray(snapshot.symbols)
      ? snapshot.symbols.filter(item => item?.symbol === intent.symbol)
      : [];
    const quoteAgeMs = symbolSpec.length === 1
      ? nowMs - symbolSpec[0].quoteTimeMsc
      : Number.POSITIVE_INFINITY;
    if (symbolSpec.length !== 1 || !positive(symbolSpec[0].point) ||
        !positive(symbolSpec[0].bid) || !positive(symbolSpec[0].ask) ||
        symbolSpec[0].ask < symbolSpec[0].bid ||
        symbolSpec[0].tradeAllowed !== true ||
        !Number.isSafeInteger(symbolSpec[0].quoteTimeMsc) ||
        quoteAgeMs < 0 || quoteAgeMs > 3000 ||
        Math.abs(average - intent.expectedPrice) > symbolSpec[0].point * 20) {
      throw new TypeError("Broker fill price or quote freshness is outside the execution tolerance.");
    }
    const positionId = String(deals[0].positionId);
    const positions = snapshot.positions.filter(position =>
      String(position.positionIdentifier) === positionId);
    if (positions.length !== 1 ||
        Number(positions[0].magic) !== botMagicNumber ||
        positions[0].symbol !== intent.symbol ||
        positions[0].direction !== intent.direction ||
        !closeEnough(positions[0].volume, volume, 1e-7) ||
        !closeEnough(positions[0].entryPrice, average, 1e-7) ||
        !closeEnough(positions[0].stopLoss, intent.stopLoss, 1e-8) ||
        !closeEnough(positions[0].takeProfit, intent.takeProfit, 1e-8)) {
      throw new TypeError("Live broker position does not match the filled order, ownership, volume or protective levels.");
    }
    return true;
  }

  if (commandType === "MODIFY_PROTECTION") {
    if (!TICKET_RE.test(String(evidence.positionTicket || "")) ||
        !TICKET_RE.test(String(evidence.positionIdentifier || "")) ||
        !["BUY", "SELL"].includes(evidence.direction) ||
        !positive(evidence.entryPrice) ||
        !positive(evidence.confirmedStopLoss) ||
        !positive(evidence.confirmedTakeProfit)) {
      throw new TypeError("Position protection evidence fields are invalid.");
    }
    const matches = snapshot.positions.filter(position =>
      String(position.positionIdentifier) === String(evidence.positionIdentifier));
    if (matches.length !== 1 ||
        String(matches[0].ticket) !== String(evidence.positionTicket) ||
        Number(matches[0].magic) !== botMagicNumber ||
        matches[0].direction !== evidence.direction ||
        !closeEnough(matches[0].entryPrice, evidence.entryPrice, 1e-8) ||
        !closeEnough(matches[0].stopLoss, evidence.confirmedStopLoss, 1e-8) ||
        !closeEnough(matches[0].takeProfit, evidence.confirmedTakeProfit, 1e-8)) {
      throw new TypeError("Latest broker position identity or SL/TP does not match the protection acknowledgement.");
    }
    const entry = matches[0].entryPrice;
    const stop = matches[0].stopLoss;
    const target = matches[0].takeProfit;
    // A broker-confirmed modification is not acceptable merely because the
    // terminal echoed the requested values: the confirmed stop must remain
    // strictly inside the original entry-to-target corridor.
    if (evidence.direction === "BUY"
      ? !(entry < stop && stop < target)
      : !(entry > stop && stop > target)) {
      throw new TypeError("Confirmed stop loss is not protective or has crossed the unchanged take-profit.");
    }
    return true;
  }

  if (commandType === "CLOSE_POSITION") {
    if (!TICKET_RE.test(String(evidence.positionTicket || "")) ||
        !TICKET_RE.test(String(evidence.positionIdentifier || "")) ||
        !TICKET_RE.test(String(evidence.brokerOrderId || "")) ||
        typeof evidence.symbol !== "string" || !evidence.symbol.trim() ||
        !["BUY", "SELL"].includes(evidence.direction) ||
        !positive(evidence.closedVolume) || !nonNegative(evidence.remainingVolume)) {
      throw new TypeError("Position closure evidence fields are invalid.");
    }
    const deals = selectedDeals(snapshot, evidence.brokerDealTickets);
    const expectedExitDealType = evidence.direction === "BUY" ? 1 : 0;
    if (!deals || deals.some(deal =>
      String(deal.positionId) !== String(evidence.positionIdentifier) ||
      String(deal.orderTicket) !== String(evidence.brokerOrderId) ||
      String(deal.symbol) !== evidence.symbol ||
      Number(deal.dealType) !== expectedExitDealType ||
      Number(deal.magic) !== botMagicNumber ||
      ![1, 2, 3].includes(deal.entryType) || !positive(deal.volume))) {
      throw new TypeError("Broker exit deals do not corroborate the reported MT5 position closure.");
    }
    const closedVolume = deals.reduce((sum, deal) => sum + deal.volume, 0);
    const positions = snapshot.positions.filter(position =>
      String(position.ticket) === String(evidence.positionTicket));
    // If the position remains open, prove it is still the same bot-owned
    // position, not merely a ticket with a matching remaining volume.
    if (positions.length > 1 || (positions.length === 1 &&
        (String(positions[0].positionIdentifier) !== String(evidence.positionIdentifier) ||
         Number(positions[0].magic) !== botMagicNumber ||
         positions[0].symbol !== evidence.symbol ||
         positions[0].direction !== evidence.direction ||
         !positive(positions[0].volume)))) {
      throw new TypeError("Remaining broker position identity or ownership does not match the bot closure.");
    }
    const remainingVolume = positions.length === 0 ? 0 : positions[0].volume;
    if (!closeEnough(closedVolume, evidence.closedVolume, 1e-7) ||
        !nonNegative(remainingVolume) ||
        !closeEnough(remainingVolume, evidence.remainingVolume, 1e-7)) {
      throw new TypeError("Broker position volume does not match the reported MT5 closure.");
    }
    return true;
  }

  throw new TypeError("Unsupported MT5 broker execution evidence command type.");
}
