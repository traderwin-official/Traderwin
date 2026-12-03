import { createHash } from "node:crypto";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const finite = value => typeof value === "number" && Number.isFinite(value);
const integer = value => Number.isSafeInteger(value);
const sha256 = value => createHash("sha256").update(value, "utf8").digest("hex");
const DEAL_TYPES_WITH_KNOWN_BALANCE_EFFECT = new Set(Array.from({ length: 18 }, (_, i) => i));

/**
 * Build an auditable broker-server-day baseline from a complete MT5 deal set.
 * The caller must obtain the entire HistorySelect interval from the terminal.
 * This function deliberately rejects truncation and unknown deal types.
 */
export function buildMt5BrokerDayHistoryEvidence({
  accountRef, accountMode, brokerLogin, brokerServer, dayKey,
  dayStartAt, historyFrom, historyThrough, snapshotAt, brokerUtcOffsetSeconds,
  currentBalance, deals, declaredDealCount, maxDeals = 5000
} = {}) {
  const validDayKey = typeof dayKey === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(dayKey) &&
    Number.isFinite(Date.parse(`${dayKey}T00:00:00.000Z`)) &&
    new Date(`${dayKey}T00:00:00.000Z`).toISOString().slice(0, 10) === dayKey;
  if (!UUID_RE.test(String(accountRef || "")) || accountMode !== "DEMO" ||
      typeof brokerLogin !== "string" || !/^\d{3,24}$/.test(brokerLogin) ||
      typeof brokerServer !== "string" || brokerServer.trim().length < 2 ||
      brokerServer.length > 128 || brokerServer.trim() !== brokerServer ||
      /[\x00-\x1f\x7f]/.test(brokerServer) || !validDayKey) {
    throw new TypeError("Exact authenticated MT5 DEMO account identity is required.");
  }
  const times = [dayStartAt, historyFrom, historyThrough, snapshotAt].map(Date.parse);
  const validOffset = integer(brokerUtcOffsetSeconds) &&
    brokerUtcOffsetSeconds >= -50400 && brokerUtcOffsetSeconds <= 50400;
  const brokerLocalDayStart = validOffset && Number.isFinite(times[0])
    ? new Date(times[0] + brokerUtcOffsetSeconds * 1000) : null;
  const isBrokerMidnight = brokerLocalDayStart &&
    brokerLocalDayStart.toISOString().slice(0, 10) === dayKey &&
    brokerLocalDayStart.getUTCHours() === 0 &&
    brokerLocalDayStart.getUTCMinutes() === 0 &&
    brokerLocalDayStart.getUTCSeconds() === 0 &&
    brokerLocalDayStart.getUTCMilliseconds() === 0;
  if (!validOffset || !isBrokerMidnight || times.some(value => !Number.isFinite(value)) ||
      times[1] > times[0] || times[2] < times[3] ||
      times[0] > times[3]) {
    throw new TypeError("Complete broker-day history interval is invalid.");
  }
  if (!finite(currentBalance) || currentBalance <= 0 ||
      !Array.isArray(deals) || !integer(declaredDealCount) ||
      declaredDealCount !== deals.length || deals.length > maxDeals ||
      !integer(maxDeals) || maxDeals < 1 || maxDeals > 50000) {
    throw new TypeError("Broker deal history is incomplete or exceeds its safety bound.");
  }

  const seen = new Set();
  let netBalanceChange = 0;
  const normalized = deals.map(deal => {
    if (!deal || typeof deal.ticket !== "string" || !/^\d{1,24}$/.test(deal.ticket) ||
        seen.has(deal.ticket) || !integer(deal.dealType) ||
        !DEAL_TYPES_WITH_KNOWN_BALANCE_EFFECT.has(deal.dealType) ||
        !integer(deal.timeMsc) || deal.timeMsc < times[0] ||
        deal.timeMsc > times[2] + 999 ||
        !finite(deal.profit) || !finite(deal.commission) ||
        !finite(deal.swap) || !finite(deal.fee)) {
      throw new TypeError("Broker history contains an unreadable, duplicate, out-of-range or unsupported deal.");
    }
    seen.add(deal.ticket);
    const net = deal.profit + deal.commission + deal.swap + deal.fee;
    if (!Number.isFinite(net)) throw new TypeError("Broker deal balance effect is non-finite.");
    netBalanceChange += net;
    return {
      ticket: deal.ticket,
      dealType: deal.dealType,
      timeMsc: deal.timeMsc,
      profit: deal.profit,
      commission: deal.commission,
      swap: deal.swap,
      fee: deal.fee
    };
  }).sort((a, b) => a.timeMsc - b.timeMsc || a.ticket.localeCompare(b.ticket));

  const dayStartBalance = Number((currentBalance - netBalanceChange).toFixed(8));
  if (!finite(dayStartBalance) || dayStartBalance <= 0) {
    throw new TypeError("Derived broker-day opening balance is invalid.");
  }
  const canonical = JSON.stringify({
    protocol: "YT_MT5_BROKER_DAY_HISTORY_V1",
    accountRef, accountMode, brokerLogin, brokerServer, dayKey,
    dayStartAt: new Date(times[0]).toISOString(),
    brokerUtcOffsetSeconds,
    historyFrom: new Date(times[1]).toISOString(),
    historyThrough: new Date(times[2]).toISOString(),
    snapshotAt: new Date(times[3]).toISOString(),
    currentBalance, declaredDealCount, netBalanceChange, dayStartBalance,
    deals: normalized
  });
  return Object.freeze({
    source: "MT5_ACCOUNT_HISTORY",
    historyComplete: true,
    dayStartAt,
    dayStartBalance,
    historyFrom,
    historyThrough,
    dealCount: normalized.length,
    netBalanceChange,
    evidenceSha256: sha256(canonical)
  });
}
