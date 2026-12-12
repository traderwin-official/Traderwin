const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TICKET_RE = /^[1-9][0-9]{0,19}$/;
const KEY_RE = /^[A-Za-z0-9._:-]{16,128}$/;
const SYMBOL_RE = /^[A-Za-z0-9._-]{1,32}$/;
const COMMANDS = new Set(["PLACE_MARKET_ORDER", "CLOSE_POSITION", "CANCEL_ORDER", "MODIFY_PROTECTION"]);
const ACKS = new Set(["RECEIVED", "APPLIED", "REJECTED", "UNKNOWN"]);
const finitePositive = value => typeof value === "number" && Number.isFinite(value) && value > 0;
const exactKeys = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).sort().join(",") === [...keys].sort().join(",");

function assert(condition, message) {
  if (!condition) throw new TypeError("MT5_PROTOCOL_INVALID:" + message);
}

/**
 * Strict version-1 DEMO command envelope validator.
 *
 * This is deliberately a validation boundary only. It does not enqueue,
 * authorize, claim, or execute broker mutations. The bridge and EA must both
 * implement this exact contract and pass integration tests before command
 * types are enabled in the database claim RPC.
 */
export function validateMt5DemoCommand(command, { accountRef, nowMs = Date.now(), maxTtlMs = 60_000 } = {}) {
  assert(exactKeys(command, [
    "protocolVersion", "commandId", "accountRef", "accountMode",
    "commandType", "idempotencyKey", "expiresAt", "payload"
  ]), "ENVELOPE_KEYS");
  assert(command.protocolVersion === 1, "UNSUPPORTED_VERSION");
  assert(UUID_RE.test(command.commandId || ""), "COMMAND_ID");
  assert(UUID_RE.test(command.accountRef || "") && command.accountRef === accountRef, "ACCOUNT_SCOPE");
  assert(command.accountMode === "DEMO", "DEMO_ONLY");
  assert(COMMANDS.has(command.commandType), "COMMAND_TYPE");
  assert(KEY_RE.test(command.idempotencyKey || ""), "IDEMPOTENCY_KEY");
  const expiry = Date.parse(command.expiresAt);
  assert(typeof command.expiresAt === "string" && Number.isFinite(expiry) &&
    expiry > nowMs && expiry - nowMs <= maxTtlMs, "EXPIRY");
  const p = command.payload;

  if (command.commandType === "PLACE_MARKET_ORDER") {
    assert(exactKeys(p, ["symbol", "side", "volume", "expectedPrice", "stopLoss", "takeProfit", "magicNumber"]), "MARKET_ORDER_KEYS");
    assert(SYMBOL_RE.test(p.symbol || ""), "SYMBOL");
    assert(p.side === "BUY" || p.side === "SELL", "SIDE");
    assert(finitePositive(p.volume) && p.volume <= 100, "VOLUME");
    assert(finitePositive(p.expectedPrice) && finitePositive(p.stopLoss) && finitePositive(p.takeProfit), "PROTECTION_LEVELS");
    assert(p.side === "BUY"
      ? p.stopLoss < p.expectedPrice && p.expectedPrice < p.takeProfit
      : p.takeProfit < p.expectedPrice && p.expectedPrice < p.stopLoss, "PROTECTION_GEOMETRY");
    assert(Number.isSafeInteger(p.magicNumber) && p.magicNumber > 0, "MAGIC_NUMBER");
  } else if (command.commandType === "CLOSE_POSITION") {
    assert(exactKeys(p, ["positionTicket", "positionIdentifier", "volume", "magicNumber"]), "CLOSE_KEYS");
    assert(TICKET_RE.test(String(p.positionTicket)) && TICKET_RE.test(String(p.positionIdentifier)), "POSITION_ID");
    assert(finitePositive(p.volume) && p.volume <= 100, "VOLUME");
    assert(Number.isSafeInteger(p.magicNumber) && p.magicNumber > 0, "MAGIC_NUMBER");
  } else if (command.commandType === "CANCEL_ORDER") {
    assert(exactKeys(p, ["orderTicket", "magicNumber"]), "CANCEL_KEYS");
    assert(TICKET_RE.test(String(p.orderTicket)), "ORDER_ID");
    assert(Number.isSafeInteger(p.magicNumber) && p.magicNumber > 0, "MAGIC_NUMBER");
  } else {
    assert(exactKeys(p, ["positionTicket", "positionIdentifier", "stopLoss", "takeProfit", "magicNumber"]), "PROTECTION_KEYS");
    assert(TICKET_RE.test(String(p.positionTicket)) && TICKET_RE.test(String(p.positionIdentifier)), "POSITION_ID");
    assert(finitePositive(p.stopLoss) && finitePositive(p.takeProfit), "PROTECTION_LEVELS");
    assert(Number.isSafeInteger(p.magicNumber) && p.magicNumber > 0, "MAGIC_NUMBER");
  }
  return Object.freeze({
    protocolVersion: 1,
    commandId: command.commandId,
    accountRef: command.accountRef,
    accountMode: "DEMO",
    commandType: command.commandType,
    idempotencyKey: command.idempotencyKey,
    expiresAt: command.expiresAt,
    payload: Object.freeze({ ...p })
  });
}

export function validateMt5DemoAcknowledgement(ack, { command, nowMs = Date.now() } = {}) {
  assert(exactKeys(ack, [
    "protocolVersion", "commandId", "accountRef", "accountMode",
    "eventId", "outcome", "occurredAt", "brokerEvidence"
  ]), "ACK_KEYS");
  assert(ack.protocolVersion === 1, "UNSUPPORTED_VERSION");
  assert(ack.commandId === command?.commandId && ack.accountRef === command?.accountRef, "ACK_SCOPE");
  assert(ack.accountMode === "DEMO", "ACK_DEMO_ONLY");
  assert(KEY_RE.test(ack.eventId || ""), "EVENT_ID");
  assert(ACKS.has(ack.outcome), "ACK_OUTCOME");
  const occurred = Date.parse(ack.occurredAt);
  assert(typeof ack.occurredAt === "string" && Number.isFinite(occurred) &&
    occurred <= nowMs + 5_000 && occurred >= nowMs - 120_000, "ACK_TIME");
  assert(ack.brokerEvidence && typeof ack.brokerEvidence === "object" &&
    !Array.isArray(ack.brokerEvidence), "BROKER_EVIDENCE");

  // APPLIED is a broker-state claim, not a transport acknowledgement. Require
  // command-specific evidence and compare it to the immutable request before
  // any caller may persist the terminal result as completed.
  if (ack.outcome === "APPLIED") {
    const e = ack.brokerEvidence;
    const ticket = value => TICKET_RE.test(String(value));
    if (command.commandType === "PLACE_MARKET_ORDER") {
      assert(exactKeys(e, ["orderTicket", "dealTicket", "positionIdentifier", "symbol", "side", "volume", "fillPrice", "magicNumber"]), "PLACE_EVIDENCE_KEYS");
      assert(ticket(e.orderTicket) && ticket(e.dealTicket) && ticket(e.positionIdentifier), "PLACE_EVIDENCE_IDS");
      assert(e.symbol === command.payload.symbol && e.side === command.payload.side, "PLACE_EVIDENCE_IDENTITY");
      assert(finitePositive(e.volume) && e.volume === command.payload.volume, "PLACE_EVIDENCE_VOLUME");
      assert(finitePositive(e.fillPrice) && e.magicNumber === command.payload.magicNumber, "PLACE_EVIDENCE_FILL");
    } else if (command.commandType === "CLOSE_POSITION") {
      assert(exactKeys(e, ["positionTicket", "positionIdentifier", "dealTicket", "closedVolume", "closePrice", "magicNumber"]), "CLOSE_EVIDENCE_KEYS");
      assert(ticket(e.positionTicket) && ticket(e.positionIdentifier) && ticket(e.dealTicket), "CLOSE_EVIDENCE_IDS");
      assert(e.positionTicket === command.payload.positionTicket && e.positionIdentifier === command.payload.positionIdentifier, "CLOSE_EVIDENCE_IDENTITY");
      assert(finitePositive(e.closedVolume) && e.closedVolume === command.payload.volume, "CLOSE_EVIDENCE_VOLUME");
      assert(finitePositive(e.closePrice) && e.magicNumber === command.payload.magicNumber, "CLOSE_EVIDENCE_FILL");
    } else if (command.commandType === "CANCEL_ORDER") {
      assert(exactKeys(e, ["orderTicket", "magicNumber", "cancelled"]), "CANCEL_EVIDENCE_KEYS");
      assert(ticket(e.orderTicket) && e.orderTicket === command.payload.orderTicket, "CANCEL_EVIDENCE_ID");
      assert(e.magicNumber === command.payload.magicNumber && e.cancelled === true, "CANCEL_EVIDENCE_STATE");
    } else {
      assert(exactKeys(e, ["positionTicket", "positionIdentifier", "stopLoss", "takeProfit", "magicNumber"]), "PROTECTION_EVIDENCE_KEYS");
      assert(ticket(e.positionTicket) && ticket(e.positionIdentifier), "PROTECTION_EVIDENCE_IDS");
      assert(e.positionTicket === command.payload.positionTicket && e.positionIdentifier === command.payload.positionIdentifier, "PROTECTION_EVIDENCE_IDENTITY");
      assert(finitePositive(e.stopLoss) && e.stopLoss === command.payload.stopLoss &&
        finitePositive(e.takeProfit) && e.takeProfit === command.payload.takeProfit &&
        e.magicNumber === command.payload.magicNumber, "PROTECTION_EVIDENCE_STATE");
    }
  }
  return Object.freeze({ ...ack, brokerEvidence: Object.freeze({ ...ack.brokerEvidence }) });
}
