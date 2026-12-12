const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDEM_RE = /^[A-Za-z0-9._:-]{16,128}$/;
const COMMAND_TYPES = new Set(["START_BOT", "STOP_BOT"]);
const ACK_OUTCOMES = new Set(["RECEIVED", "APPLIED", "REJECTED", "UNKNOWN"]);
const BOT_STATES = new Set(["RUNNING", "STOPPED", "UNKNOWN"]);

function fail(message) { throw new TypeError("Invalid MT5 text protocol record: " + message); }
function assertAsciiLine(value, maxBytes) {
  if (typeof value !== "string" || value.length < 1 || Buffer.byteLength(value, "utf8") > maxBytes) fail("length");
  if (/[\r\0\x01-\x08\x0B\x0C\x0E-\x1F\x7F-\uFFFF]/.test(value)) fail("non-ASCII or control character");
  const withoutFinalLf = value.endsWith("\n") ? value.slice(0, -1) : value;
  if (withoutFinalLf.includes("\n")) fail("multiple records");
}
function fieldsOf(line, maxBytes) {
  assertAsciiLine(line, maxBytes);
  if (!line.endsWith("\n")) fail("missing line terminator");
  return line.endsWith("\n") ? line.slice(0, -1).split("|") : line.split("|");
}

export function encodeMt5CommandRecord(command, { nowMs = Date.now() } = {}) {
  const expiresAt = Date.parse(command?.expiresAt);
  if (!UUID_RE.test(command?.id || "") || !UUID_RE.test(command?.accountRef || "") ||
      command.accountMode !== "DEMO" || !COMMAND_TYPES.has(command.commandType) ||
      !IDEM_RE.test(command.idempotencyKey || "") || !Number.isFinite(expiresAt) ||
      expiresAt <= nowMs || expiresAt - nowMs > 60_000) fail("command fields");
  const unixSeconds = Math.floor(expiresAt / 1000);
  if (unixSeconds * 1000 <= nowMs) fail("expiry precision");
  const line = ["YTMT5CMD1", command.id, command.accountRef, "DEMO",
    command.commandType, command.idempotencyKey, String(unixSeconds)].join("|") + "\n";
  assertAsciiLine(line, 512);
  return line;
}

export function decodeMt5CommandRecord(line, { expectedAccountRef, nowMs = Date.now() } = {}) {
  const fields = fieldsOf(line, 512);
  if (fields.length !== 7 || fields[0] !== "YTMT5CMD1" ||
      !UUID_RE.test(fields[1] || "") || !UUID_RE.test(fields[2] || "") ||
      fields[2] !== expectedAccountRef || fields[3] !== "DEMO" ||
      !COMMAND_TYPES.has(fields[4]) || !IDEM_RE.test(fields[5] || "") ||
      !/^(0|[1-9][0-9]{0,10})$/.test(fields[6] || "")) fail("command grammar");
  const expiresAtMs = Number(fields[6]) * 1000;
  if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= nowMs ||
      expiresAtMs - nowMs > 60_000) fail("command expiry");
  return Object.freeze({
    id: fields[1], accountRef: fields[2], accountMode: "DEMO",
    commandType: fields[4], idempotencyKey: fields[5],
    expiresAt: new Date(expiresAtMs).toISOString()
  });
}

export function encodeMt5EmptyQueueRecord(accountRef) {
  if (!UUID_RE.test(accountRef || "")) fail("account reference");
  return "YTMT5EMPTY1|" + accountRef + "|DEMO\n";
}

export function decodeMt5AckRecord(line) {
  const fields = fieldsOf(line, 256);
  if (fields.length !== 6 || fields[0] !== "YTMT5ACK1" ||
      !UUID_RE.test(fields[1] || "") || !ACK_OUTCOMES.has(fields[2]) ||
      !["CONFIRMED", "UNCONFIRMED"].includes(fields[3]) ||
      !BOT_STATES.has(fields[4]) || !["0", "1"].includes(fields[5])) fail("ack grammar");
  if (fields[2] === "APPLIED") {
    if (fields[3] !== "CONFIRMED" || fields[4] !== "STOPPED" || fields[5] !== "1") fail("applied evidence");
  } else if (fields[3] !== "UNCONFIRMED" || fields[4] !== "UNKNOWN" || fields[5] !== "0") {
    fail("non-applied evidence");
  }
  return Object.freeze({
    eventId: fields[1], outcome: fields[2],
    evidence: { terminalStatus: fields[3], botState: fields[4], pendingOrdersCancelled: fields[5] === "1" }
  });
}
