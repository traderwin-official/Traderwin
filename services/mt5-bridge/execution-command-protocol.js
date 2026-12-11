const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDEM_RE = /^[A-Za-z0-9._:-]{16,128}$/;
const TICKET_RE = /^[1-9][0-9]{0,18}$/;\nconst MAX_MT5_TICKET = 9223372036854775807n;
const SYMBOL_RE = /^[A-Za-z0-9._-]{1,32}$/;
const COMMAND_TYPES = new Set([
  "PLACE_MARKET_ORDER", "CLOSE_POSITION", "CANCEL_ORDER", "MODIFY_PROTECTION"
]);
const MAX_LINE_BYTES = 1024;

function fail(reason) {
  throw new TypeError("MT5_EXECUTION_PROTOCOL_INVALID:" + reason);
}
function exactKeys(value, keys) {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).sort().join(",") === [...keys].sort().join(",");
}
function safeNumber(value, name) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) fail(name);
  const text = String(value);
  // MQL5 wire numbers are plain decimal strings, never exponent notation.
  if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,12})?$/.test(text)) fail(name + "_FORMAT");
  return text;
}
function safeTicket(value, name) {
  const text = String(value);
  if (!TICKET_RE.test(text) || BigInt(text) > MAX_MT5_TICKET) fail(name);
  return text;
}
function safeMagic(value) {
  if (!Number.isSafeInteger(value) || value <= 0) fail("MAGIC_NUMBER");
  return String(value);
}
function validatePayload(type, payload) {
  if (type === "PLACE_MARKET_ORDER") {
    if (!exactKeys(payload, ["symbol", "side", "volume", "expectedPrice", "stopLoss", "takeProfit", "magicNumber"])) fail("PLACE_KEYS");
    if (!SYMBOL_RE.test(payload.symbol || "")) fail("SYMBOL");
    if (payload.side !== "BUY" && payload.side !== "SELL") fail("SIDE");
    const volume = safeNumber(payload.volume, "VOLUME");
    const expectedPrice = safeNumber(payload.expectedPrice, "EXPECTED_PRICE");
    const stopLoss = safeNumber(payload.stopLoss, "STOP_LOSS");
    const takeProfit = safeNumber(payload.takeProfit, "TAKE_PROFIT");
    if (payload.side === "BUY"
      ? !(payload.stopLoss < payload.expectedPrice && payload.expectedPrice < payload.takeProfit)
      : !(payload.takeProfit < payload.expectedPrice && payload.expectedPrice < payload.stopLoss)) fail("PROTECTION_GEOMETRY");
    return [payload.symbol, payload.side, volume, expectedPrice, stopLoss, takeProfit, safeMagic(payload.magicNumber)];
  }
  if (type === "CLOSE_POSITION") {
    if (!exactKeys(payload, ["positionTicket", "positionIdentifier", "volume", "magicNumber"])) fail("CLOSE_KEYS");
    return [
      safeTicket(payload.positionTicket, "POSITION_TICKET"),
      safeTicket(payload.positionIdentifier, "POSITION_IDENTIFIER"),
      safeNumber(payload.volume, "VOLUME"),
      safeMagic(payload.magicNumber)
    ];
  }
  if (type === "CANCEL_ORDER") {
    if (!exactKeys(payload, ["orderTicket", "magicNumber"])) fail("CANCEL_KEYS");
    return [safeTicket(payload.orderTicket, "ORDER_TICKET"), safeMagic(payload.magicNumber)];
  }
  if (type === "MODIFY_PROTECTION") {
    if (!exactKeys(payload, ["positionTicket", "positionIdentifier", "stopLoss", "takeProfit", "magicNumber"])) fail("PROTECTION_KEYS");
    return [
      safeTicket(payload.positionTicket, "POSITION_TICKET"),
      safeTicket(payload.positionIdentifier, "POSITION_IDENTIFIER"),
      safeNumber(payload.stopLoss, "STOP_LOSS"),
      safeNumber(payload.takeProfit, "TAKE_PROFIT"),
      safeMagic(payload.magicNumber)
    ];
  }
  fail("COMMAND_TYPE");
}
function validateHeader(command, nowMs) {
  if (!command || typeof command !== "object" || Array.isArray(command)) fail("ENVELOPE");
  if (!UUID_RE.test(command.id || "") || !UUID_RE.test(command.accountRef || "")) fail("IDENTITY");
  if (command.accountMode !== "DEMO") fail("DEMO_ONLY");
  if (!COMMAND_TYPES.has(command.commandType)) fail("COMMAND_TYPE");
  if (!IDEM_RE.test(command.idempotencyKey || "")) fail("IDEMPOTENCY_KEY");
  const expiry = Date.parse(command.expiresAt);
  if (!Number.isFinite(expiry) || expiry <= nowMs || expiry - nowMs > 60_000) fail("EXPIRY");
  const unixSeconds = Math.floor(expiry / 1000);
  if (unixSeconds * 1000 <= nowMs) fail("EXPIRY_PRECISION");
  return String(unixSeconds);
}

/**
 * Version-2 ASCII wire encoder for the four broker mutation commands.
 * This is a serialization/validation layer only. It does not make commands
 * claimable, dispatchable, or executable; the SQL gate and EA remain disabled.
 */
export function encodeMt5ExecutionCommandRecord(command, { nowMs = Date.now() } = {}) {
  const expires = validateHeader(command, nowMs);
  const payloadFields = validatePayload(command.commandType, command.payload);
  const fields = [
    "YTMT5CMD2", command.id, command.accountRef, "DEMO",
    command.commandType, command.idempotencyKey, expires, ...payloadFields
  ];
  const line = fields.join("|") + "\n";
  if (Buffer.byteLength(line, "ascii") > MAX_LINE_BYTES || /[^\x20-\x7e\n]/.test(line)) fail("LINE_BOUNDS");
  return line;
}

export function decodeMt5ExecutionCommandRecord(line, { expectedAccountRef, nowMs = Date.now() } = {}) {
  if (typeof line !== "string" || !line.endsWith("\n") || line.includes("\r") ||
      /[^\x20-\x7e\n]/.test(line) || Buffer.byteLength(line, "ascii") > MAX_LINE_BYTES ||
      line.slice(0, -1).includes("\n")) fail("LINE_GRAMMAR");
  const fields = line.slice(0, -1).split("|");
  if (fields.length < 9 || fields[0] !== "YTMT5CMD2" ||
      !UUID_RE.test(fields[1] || "") || !UUID_RE.test(fields[2] || "") ||
      fields[2] !== expectedAccountRef || fields[3] !== "DEMO" ||
      !COMMAND_TYPES.has(fields[4]) || !IDEM_RE.test(fields[5] || "") ||
      !/^[1-9][0-9]{0,10}$/.test(fields[6] || "")) fail("HEADER");
  const expiryMs = Number(fields[6]) * 1000;
  if (!Number.isSafeInteger(expiryMs) || expiryMs <= nowMs || expiryMs - nowMs > 60_000) fail("EXPIRY");
  const type = fields[4];
  const f = fields.slice(7);
  let payload;
  const number = (value, name) => {
    if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,12})?$/.test(value || "")) fail(name);
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) fail(name);
    return parsed;
  };
  const ticket = (value, name) => {
    if (!TICKET_RE.test(value || "") || BigInt(value) > MAX_MT5_TICKET) fail(name);
    return value;
  };
  const magic = value => {
    if (!/^[1-9][0-9]{0,15}$/.test(value || "") || !Number.isSafeInteger(Number(value))) fail("MAGIC_NUMBER");
    return Number(value);
  };
  if (type === "PLACE_MARKET_ORDER") {
    if (f.length !== 7 || !SYMBOL_RE.test(f[0] || "") || !["BUY", "SELL"].includes(f[1])) fail("PLACE_FIELDS");
    payload = { symbol:f[0], side:f[1], volume:number(f[2],"VOLUME"), expectedPrice:number(f[3],"EXPECTED_PRICE"), stopLoss:number(f[4],"STOP_LOSS"), takeProfit:number(f[5],"TAKE_PROFIT"), magicNumber:magic(f[6]) };
  } else if (type === "CLOSE_POSITION") {
    if (f.length !== 4) fail("CLOSE_FIELDS");
    payload = { positionTicket:ticket(f[0],"POSITION_TICKET"), positionIdentifier:ticket(f[1],"POSITION_IDENTIFIER"), volume:number(f[2],"VOLUME"), magicNumber:magic(f[3]) };
  } else if (type === "CANCEL_ORDER") {
    if (f.length !== 2) fail("CANCEL_FIELDS");
    payload = { orderTicket:ticket(f[0],"ORDER_TICKET"), magicNumber:magic(f[1]) };
  } else {
    if (f.length !== 5) fail("PROTECTION_FIELDS");
    payload = { positionTicket:ticket(f[0],"POSITION_TICKET"), positionIdentifier:ticket(f[1],"POSITION_IDENTIFIER"), stopLoss:number(f[2],"STOP_LOSS"), takeProfit:number(f[3],"TAKE_PROFIT"), magicNumber:magic(f[4]) };
  }
  // Re-run the shared payload validator so the decoder enforces the same
  // BUY/SELL protective geometry and exact field contract as the encoder.
  validatePayload(type, payload);
  return Object.freeze({
    id: fields[1], accountRef: fields[2], accountMode: "DEMO",
    commandType: type, idempotencyKey: fields[5],
    expiresAt: new Date(expiryMs).toISOString(),
    payload: Object.freeze(payload)
  });
}
