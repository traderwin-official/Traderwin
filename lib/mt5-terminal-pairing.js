import { createHash, randomBytes, randomUUID } from "node:crypto";

const validText = value => typeof value === "string" && value.trim().length > 0;
const ACCOUNT_MODES = new Set(["DEMO", "REAL"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function validateMt5PairingRequest(body = {}) {
  const accountMode = String(body.accountMode || "DEMO").trim().toUpperCase();
  const brokerLogin = String(body.brokerLogin || "").trim();
  const brokerServer = String(body.brokerServer || "").trim();
  const brokerCompany = String(body.brokerCompany || "").trim();
  const accountLabel = String(body.accountLabel || "").trim();
  if (!ACCOUNT_MODES.has(accountMode) ||
      !/^\d{3,24}$/.test(brokerLogin) ||
      brokerServer.length < 2 || brokerServer.length > 160 ||
      /[\r\n\0]/.test(brokerServer) ||
      brokerCompany.length > 160 || /[\r\n\0]/.test(brokerCompany) ||
      accountLabel.length > 80 || /[\r\n\0]/.test(accountLabel)) {
    throw new TypeError("Provide a valid MT5 account mode, numeric broker login and exact broker server name.");
  }
  return Object.freeze({
    accountMode,
    brokerLogin,
    brokerServer,
    brokerCompany: brokerCompany || null,
    accountLabel: accountLabel || null
  });
}

export function createMt5TerminalCredential() {
  const accountRef = randomUUID();
  const terminalToken = randomBytes(32).toString("base64url");
  const terminalTokenHash = createHash("sha256").update(terminalToken, "utf8").digest("hex");
  return Object.freeze({ accountRef, terminalToken, terminalTokenHash });
}

export function hashMt5TerminalToken(token) {
  if (!validText(token) || token.length < 32 || token.length > 128) {
    throw new TypeError("Invalid MT5 terminal token.");
  }
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function validMt5AccountRef(value) {
  return typeof value === "string" && UUID_RE.test(value);
}
