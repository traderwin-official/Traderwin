import test from "node:test";
import assert from "node:assert/strict";
import { loadCftcGoldCotContext } from "../lib/analyst-cftc-cot.js";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const row = (date, long, short) => ({
  cftc_contract_market_code: "088691",
  report_date_as_yyyy_mm_dd: date,
  open_interest_all: "400000",
  managed_money_positions_long_all: String(long),
  managed_money_positions_short_all: String(short),
  managed_money_positions_spread_all: "12000"
});
const response = rows => ({ ok: true, headers: { get: () => "application/json" }, json: async () => rows });

test("CFTC adapter requests official futures-only COMEX gold and returns delayed context", async () => {
  let requested;
  const result = await loadCftcGoldCotContext({
    now: NOW,
    fetchImpl: async url => { requested = new URL(url); return response([
      row("2026-12-01T00:00:00.000", 90000, 30000),
      row("2026-11-24T00:00:00.000", 95000, 32000)
    ]); }
  });
  assert.equal(requested.origin, "https://publicreporting.cftc.gov");
  assert.equal(requested.pathname, "/resource/72hh-3qpy.json");
  assert.match(requested.searchParams.get("$where"), /088691/);
  assert.equal(result.status, "AVAILABLE");
  assert.equal(result.observations.length, 2);
  assert.equal(result.observations[0].managedMoneyNet, 60000);
  assert.equal(result.weeklyNetChange, -3000);
  assert.equal(result.executionAuthorized, false);
});

test("CFTC adapter rejects other contracts, future and stale reports", async () => {
  const other = await loadCftcGoldCotContext({ now: NOW, fetchImpl: async () => response([{
    ...row("2026-12-01T00:00:00.000", 90000, 30000), cftc_contract_market_code: "088695"
  }]) });
  const future = await loadCftcGoldCotContext({ now: NOW, fetchImpl: async () => response([row("2027-01-01T00:00:00.000", 90000, 30000)]) });
  const stale = await loadCftcGoldCotContext({ now: NOW, fetchImpl: async () => response([row("2026-11-01T00:00:00.000", 90000, 30000)]) });
  assert.equal(other.status, "UNAVAILABLE");
  assert.equal(future.status, "UNAVAILABLE");
  assert.equal(stale.reason, "CFTC_REPORT_STALE");
});

test("CFTC adapter fails closed on API errors and malformed payloads", async () => {
  const badType = await loadCftcGoldCotContext({ now: NOW, fetchImpl: async () => ({ ok: true, headers: { get: () => "text/html" } }) });
  const badShape = await loadCftcGoldCotContext({ now: NOW, fetchImpl: async () => response({ rows: [] }) });
  assert.equal(badType.status, "UNAVAILABLE");
  assert.equal(badShape.status, "UNAVAILABLE");
});
