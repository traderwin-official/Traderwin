const SERIES = Object.freeze([
  { id: "CUSR0000SA0", name: "US CPI, all items", unit: "index (1982-84=100)", category: "INFLATION" },
  { id: "CUSR0000SA0L1E", name: "US CPI less food and energy", unit: "index (1982-84=100)", category: "CORE_INFLATION" },
  { id: "LNS14000000", name: "US unemployment rate", unit: "percent", category: "LABOUR" },
  { id: "CES0000000001", name: "US total nonfarm payroll employment", unit: "thousands of jobs", category: "LABOUR" },
  { id: "CES0500000003", name: "US average hourly earnings", unit: "USD per hour", category: "WAGES" }
]);
const finite = Number.isFinite;
const unavailable = reason => ({
  status: "UNAVAILABLE", provider: "US_BUREAU_OF_LABOR_STATISTICS",
  reason, retrievedAt: null, observations: [], executionAuthorized: false,
  limitation: "Official monthly observations are macro context, not intraday signals or event-calendar clearance."
});

/**
 * Optional official BLS macro observation adapter. Requires a server-side BLS
 * API v2 registration key. It deliberately does not create event clearance,
 * predict direction, or enter the market-intelligence gate.
 */
export async function loadBlsMacroObservations({
  now = Date.now(), env = process.env, fetchImpl = globalThis.fetch
} = {}) {
  const key = String(env.MARKET_ANALYST_BLS_API_KEY || "").trim();
  if (!key || key.length > 256 || !finite(now) || typeof fetchImpl !== "function") {
    return unavailable("BLS_API_KEY_NOT_CONFIGURED_OR_INVALID");
  }
  const year = new Date(now).getUTCFullYear();
  const body = {
    seriesid: SERIES.map(item => item.id),
    startyear: String(year - 1),
    endyear: String(year),
    registrationkey: key
  };
  try {
    const response = await fetchImpl("https://api.bls.gov/publicAPI/v2/timeseries/data/", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000)
    });
    if (!response?.ok || !String(response.headers?.get?.("content-type") || "").toLowerCase().includes("application/json")) {
      return unavailable("BLS_HTTP_OR_CONTENT_TYPE_FAILURE");
    }
    const payload = await response.json();
    if (payload?.status !== "REQUEST_SUCCEEDED" || !payload?.Results) {
      return unavailable("BLS_API_REPORTED_FAILURE");
    }
    const resultGroups = Array.isArray(payload.Results) ? payload.Results : [payload.Results];
    const seriesRows = resultGroups.flatMap(group => Array.isArray(group?.series) ? group.series : []);
    if (!seriesRows.length) return unavailable("BLS_API_SERIES_MISSING");
    const byId = new Map(seriesRows.map(item => [item?.seriesID, item]));
    const observations = [];
    for (const definition of SERIES) {
      const rows = byId.get(definition.id)?.data;
      if (!Array.isArray(rows)) continue;
      const latest = rows
        .filter(row => {
          if (!/^\d{4}$/.test(String(row?.year || "")) || !/^M(?:0[1-9]|1[0-2])$/.test(String(row?.period || "")) ||
              row?.value === undefined || row?.value === null || String(row.value).trim() === "" || !finite(Number(row.value))) return false;
          const observationYear = Number(row.year);
          const observationMonth = Number(row.period.slice(1));
          const currentYear = new Date(now).getUTCFullYear();
          const currentMonth = new Date(now).getUTCMonth() + 1;
          return observationYear < currentYear || (observationYear === currentYear && observationMonth <= currentMonth);
        })
        .sort((a, b) => Number(b.year) - Number(a.year) || Number(b.period.slice(1)) - Number(a.period.slice(1)))[0];
      if (!latest) continue;
      observations.push({
        seriesId: definition.id,
        name: definition.name,
        category: definition.category,
        value: Number(latest.value),
        unit: definition.unit,
        observationPeriod: String(latest.year) + "-" + String(latest.period),
        periodName: typeof latest.periodName === "string" ? latest.periodName.slice(0, 20) : null,
        footnotes: Array.isArray(latest.footnotes)
          ? latest.footnotes.map(item => typeof item?.text === "string" ? item.text.slice(0, 120) : "").filter(Boolean).slice(0, 3)
          : []
      });
    }
    const retrievedAt = new Date(now).toISOString();
    return {
      status: observations.length === SERIES.length ? "AVAILABLE" : observations.length ? "PARTIAL" : "UNAVAILABLE",
      provider: "US_BUREAU_OF_LABOR_STATISTICS",
      reason: observations.length === SERIES.length ? null : "ONE_OR_MORE_SERIES_MISSING",
      retrievedAt,
      observations,
      seriesRequested: SERIES.length,
      seriesReturned: observations.length,
      executionAuthorized: false,
      limitation: "Monthly observation periods are not publication timestamps. These values are contextual only; they do not establish a live event window, calendar CLEAR status, or BUY/SELL direction.",
      attribution: "BLS data retrieved " + retrievedAt + ". BLS.gov cannot vouch for the data or analyses derived from these data after retrieval."
    };
  } catch {
    return unavailable("BLS_REQUEST_OR_PARSE_FAILED");
  }
}
