const finite = Number.isFinite;
const unavailable = reason => ({
  status: "UNAVAILABLE", provider: "US_COMMODITY_FUTURES_TRADING_COMMISSION",
  reason, retrievedAt: null, observations: [], executionAuthorized: false,
  limitation: "CFTC COT is weekly delayed positioning context, not live order flow or an intraday signal."
});

/**
 * Fetches the official CFTC Disaggregated Futures-Only COMEX Gold COT rows.
 * Tuesday positions are normally published Friday; this adapter is context-only.
 */
export async function loadCftcGoldCotContext({ now = Date.now(), fetchImpl = globalThis.fetch } = {}) {
  if (!finite(now) || typeof fetchImpl !== "function") return unavailable("INVALID_RUNTIME");
  const params = new URLSearchParams({
    "$where": "cftc_contract_market_code='088691'",
    "$order": "report_date_as_yyyy_mm_dd DESC",
    "$limit": "2"
  });
  try {
    const response = await fetchImpl("https://publicreporting.cftc.gov/resource/72hh-3qpy.json?" + params.toString(), {
      method: "GET", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(5000)
    });
    if (!response?.ok || !String(response.headers?.get?.("content-type") || "").toLowerCase().includes("application/json")) {
      return unavailable("CFTC_HTTP_OR_CONTENT_TYPE_FAILURE");
    }
    const rows = await response.json();
    if (!Array.isArray(rows)) return unavailable("CFTC_RESPONSE_SHAPE_INVALID");
    const valid = rows.filter(row => {
      const stamp = Date.parse(row?.report_date_as_yyyy_mm_dd || "");
      return row?.cftc_contract_market_code === "088691" &&
        Number.isFinite(stamp) && stamp <= now &&
        [row.open_interest_all, row.managed_money_positions_long_all, row.managed_money_positions_short_all]
          .every(value => value !== null && value !== undefined && value !== "" && finite(Number(value)));
    }).sort((a, b) => Date.parse(b.report_date_as_yyyy_mm_dd) - Date.parse(a.report_date_as_yyyy_mm_dd)).slice(0, 2);
    if (!valid.length) return unavailable("CFTC_GOLD_ROWS_NOT_FOUND");
    const latestStamp = Date.parse(valid[0].report_date_as_yyyy_mm_dd);
    const ageDays = (now - latestStamp) / 86400000;
    if (ageDays > 14) return unavailable("CFTC_REPORT_STALE");
    const observations = valid.map(row => {
      const long = Number(row.managed_money_positions_long_all);
      const short = Number(row.managed_money_positions_short_all);
      return {
        reportDate: new Date(Date.parse(row.report_date_as_yyyy_mm_dd)).toISOString().slice(0, 10),
        openInterest: Number(row.open_interest_all),
        managedMoneyLong: long,
        managedMoneyShort: short,
        managedMoneySpreading: row.managed_money_positions_spread_all !== null &&
          row.managed_money_positions_spread_all !== undefined && row.managed_money_positions_spread_all !== "" &&
          finite(Number(row.managed_money_positions_spread_all))
          ? Number(row.managed_money_positions_spread_all) : null,
        managedMoneyNet: long - short,
        contractMarketCode: "088691",
        contract: "COMEX GOLD futures only"
      };
    });
    const latest = observations[0], previous = observations[1] || null;
    return {
      status: "AVAILABLE", provider: "US_COMMODITY_FUTURES_TRADING_COMMISSION",
      dataset: "Disaggregated Futures Only (72hh-3qpy)",
      retrievedAt: new Date(now).toISOString(),
      reportDate: latest.reportDate,
      ageDays: Number(ageDays.toFixed(2)),
      observations,
      weeklyNetChange: previous && (Date.parse(latest.reportDate) - Date.parse(previous.reportDate)) / 86400000 <= 14
        ? latest.managedMoneyNet - previous.managedMoneyNet : null,
      executionAuthorized: false,
      limitation: "Weekly CFTC positioning is based on Tuesday positions and normally released Friday. It is delayed futures positioning, not live order flow, spot gold positioning, or a directional trigger.",
      attribution: "Source: U.S. Commodity Futures Trading Commission, Disaggregated Commitments of Traders, Futures Only; COMEX Gold contract 088691."
    };
  } catch {
    return unavailable("CFTC_REQUEST_OR_PARSE_FAILED");
  }
}
