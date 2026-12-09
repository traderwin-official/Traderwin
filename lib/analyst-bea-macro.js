const finite = Number.isFinite;
const unavailable = reason => ({
  status: "UNAVAILABLE", provider: "US_BUREAU_OF_ECONOMIC_ANALYSIS",
  reason, retrievedAt: null, observations: [], executionAuthorized: false,
  limitation: "BEA PCE monthly changes are macro context, not intraday signals or event-calendar clearance."
});

/**
 * Optional BEA NIPA monthly PCE price-change context adapter.
 * Requests a fixed, bounded monthly table window. It does not create event
 * clearance, infer release surprises, predict direction, or authorize trades.
 */
export async function loadBeaPceMacroObservations({
  now = Date.now(), env = process.env, fetchImpl = globalThis.fetch
} = {}) {
  const key = String(env.MARKET_ANALYST_BEA_API_KEY || "").trim();
  if (!/^[A-Za-z0-9-]{36}$/.test(key) || !finite(now) || typeof fetchImpl !== "function") {
    return unavailable("BEA_API_KEY_NOT_CONFIGURED_OR_INVALID");
  }
  const year = new Date(now).getUTCFullYear();
  const params = new URLSearchParams({
    UserID: key, method: "GetData", DatasetName: "NIPA",
    TableName: "T20807", Frequency: "M",
    Year: [year - 1, year].join(","), ResultFormat: "JSON"
  });
  try {
    const response = await fetchImpl("https://apps.bea.gov/api/data/?" + params.toString(), {
      method: "GET", headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(5000)
    });
    if (!response?.ok || !String(response.headers?.get?.("content-type") || "").toLowerCase().includes("application/json")) {
      return unavailable("BEA_HTTP_OR_CONTENT_TYPE_FAILURE");
    }
    const payload = await response.json();
    const root = payload?.BEAAPI;
    const results = root?.Results;
    if (!root || !results || results.Error || results.ErrorMsg || results.ErrorDescription) {
      return unavailable("BEA_API_REPORTED_FAILURE");
    }
    const rows = Array.isArray(results.Data) ? results.Data : [];
    if (!rows.length) return unavailable("BEA_DATA_ROWS_MISSING");
    const observations = rows.filter(row => {
      const period = String(row?.TimePeriod || "");
      const value = String(row?.DataValue ?? "").replace(/,/g, "").trim();
      const description = String(row?.LineDescription || "");
      return /^\d{4}M(?:0?[1-9]|1[0-2])$/.test(period) &&
        value !== "" && !["(NA)", "(D)", "(NM)", "(L)", "(S)", "---"].includes(value) &&
        finite(Number(value)) &&
        (/personal consumption expenditures\s*\(PCE\)/i.test(description) || /personal consumption expenditures.*excluding food and energy|PCE excluding food and energy/i.test(description)) &&
        !/goods|services|durable|nondurable|market-based/i.test(description);
    }).filter(row => {
      const period = String(row.TimePeriod);
      const obsYear = Number(period.slice(0, 4));
      const obsMonth = Number(period.slice(5));
      const currentYear = new Date(now).getUTCFullYear();
      const currentMonth = new Date(now).getUTCMonth() + 1;
      return obsYear < currentYear || (obsYear === currentYear && obsMonth <= currentMonth);
    }).sort((a, b) => String(a.TimePeriod).localeCompare(String(b.TimePeriod))).slice(-24)
      .map(row => ({
        seriesId: String(row.LineNumber || row.LineDescription || "BEA_T20807").slice(0, 48),
        name: String(row.LineDescription || "PCE price index").slice(0, 120),
        category: /excluding food and energy|less food and energy|core/i.test(String(row.LineDescription))
          ? "CORE_PCE_MONTHLY_CHANGE" : "PCE_MONTHLY_CHANGE",
        value: Number(String(row.DataValue).replace(/,/g, "")),
        unit: String(row.UNIT || row.METRIC_NAME || "BEA reported percent change").slice(0, 64),
        observationPeriod: String(row.TimePeriod).replace(/M/, "-M"),
        note: String(row.NoteRef || "").slice(0, 40)
      }));
    if (!observations.length) return unavailable("BEA_PCE_PRICE_INDEX_ROWS_NOT_FOUND");
    const retrievedAt = new Date(now).toISOString();
    return {
      status: "AVAILABLE", provider: "US_BUREAU_OF_ECONOMIC_ANALYSIS",
      reason: null, retrievedAt, observations,
      table: "NIPA T20807", seriesReturned: observations.length,
      executionAuthorized: false,
      limitation: "BEA monthly PCE inflation-change observations are contextual only. Observation period is not the publication timestamp and does not establish a live release window, calendar CLEAR status, or BUY/SELL direction.",
      attribution: "Source: U.S. Bureau of Economic Analysis, NIPA Table T20807; retrieved " + retrievedAt + "."
    };
  } catch {
    return unavailable("BEA_REQUEST_OR_PARSE_FAILED");
  }
}
