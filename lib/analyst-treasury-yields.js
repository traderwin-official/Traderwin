const finite = Number.isFinite;
const unavailable = reason => ({
  status: "UNAVAILABLE", provider: "US_DEPARTMENT_OF_THE_TREASURY",
  reason, retrievedAt: null, observations: [], executionAuthorized: false,
  limitation: "Daily Treasury par and real yields are delayed end-of-day context, not live market prices or intraday triggers."
});

function readTag(xml, name) {
  const escaped = name.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&");
  const match = xml.match(new RegExp("<(?:[A-Za-z0-9_]+:)?" + escaped + "\\b[^>]*>([^<]*)<\\/(?:[A-Za-z0-9_]+:)?" + escaped + ">", "i"));
  return match ? match[1].trim() : null;
}

function parseFeed(xml, field) {
  const entries = [...xml.matchAll(/<entry\\b[\\s\\S]*?<\\/entry>/gi)].map(match => match[0]);
  return entries.map(entry => {
    const rawDate = readTag(entry, "NEW_DATE");
    const rawValue = readTag(entry, field);
    const date = rawDate ? rawDate.slice(0, 10) : "";
    const value = rawValue === null || rawValue === "" || /^N\\/?A$/i.test(rawValue) ? null : Number(rawValue);
    return /^\\d{4}-\\d{2}-\\d{2}$/.test(date) && finite(value) ? { date, value } : null;
  }).filter(Boolean);
}

/**
 * Reads official U.S. Treasury daily nominal and TIPS real 10-year par yields.
 * Only matching observation dates are joined; no weekend/holiday values are filled.
 */
export async function loadTreasuryYieldContext({ now = Date.now(), fetchImpl = globalThis.fetch } = {}) {
  if (!finite(now) || typeof fetchImpl !== "function") return unavailable("INVALID_RUNTIME");
  const date = new Date(now);
  const month = String(date.getUTCFullYear()) + String(date.getUTCMonth() + 1).padStart(2, "0");
  const endpoint = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml";
  const nominalUrl = endpoint + "?" + new URLSearchParams({ data: "daily_treasury_yield_curve", field_tdr_date_value_month: month });
  const realUrl = endpoint + "?" + new URLSearchParams({ data: "daily_treasury_real_yield_curve", field_tdr_date_value_month: month });
  try {
    const [nominalResponse, realResponse] = await Promise.all([
      fetchImpl(nominalUrl, { headers: { Accept: "application/xml, text/xml" }, signal: AbortSignal.timeout(5000) }),
      fetchImpl(realUrl, { headers: { Accept: "application/xml, text/xml" }, signal: AbortSignal.timeout(5000) })
    ]);
    const validResponse = response => response?.ok &&
      String(response.headers?.get?.("content-type") || "").toLowerCase().includes("xml");
    if (!validResponse(nominalResponse) || !validResponse(realResponse)) return unavailable("TREASURY_HTTP_OR_CONTENT_TYPE_FAILURE");
    const [nominalXml, realXml] = await Promise.all([nominalResponse.text(), realResponse.text()]);
    if (nominalXml.length < 100 || realXml.length < 100) return unavailable("TREASURY_FEED_EMPTY");
    const nominal = new Map(parseFeed(nominalXml, "BC_10YEAR").map(item => [item.date, item.value]));
    const real = new Map(parseFeed(realXml, "BC_10YEAR").map(item => [item.date, item.value]));
    const today = new Date(now).toISOString().slice(0, 10);
    const observations = [...nominal.keys()].filter(day => real.has(day) && day <= today)
      .sort().slice(-10).map(day => ({
        observationDate: day,
        nominal10YearPercent: nominal.get(day),
        real10YearPercent: real.get(day)
      }));
    if (!observations.length) return unavailable("TREASURY_MATCHING_10Y_OBSERVATIONS_MISSING");
    const latest = observations[observations.length - 1];
    const ageDays = (now - Date.parse(latest.observationDate + "T00:00:00.000Z")) / 86400000;
    if (ageDays > 7) return unavailable("TREASURY_YIELD_OBSERVATION_STALE");
    const previous = observations.length > 1 ? observations[observations.length - 2] : null;
    return {
      status: "AVAILABLE", provider: "US_DEPARTMENT_OF_THE_TREASURY",
      retrievedAt: new Date(now).toISOString(), observationDate: latest.observationDate,
      ageDays: Number(ageDays.toFixed(2)), observations,
      nominal10YearDailyChange: previous ? latest.nominal10YearPercent - previous.nominal10YearPercent : null,
      real10YearDailyChange: previous ? latest.real10YearPercent - previous.real10YearPercent : null,
      executionAuthorized: false,
      limitation: "Daily par yields are indicative end-of-day rates, not live tradable prices. Real yields are TIPS par yields; these observations are context-only and cannot establish calendar CLEAR or a BUY/SELL direction.",
      attribution: "Source: U.S. Department of the Treasury, Daily Treasury Par Yield Curve Rates and Daily Treasury Par Real Yield Curve Rates."
    };
  } catch {
    return unavailable("TREASURY_REQUEST_OR_PARSE_FAILED");
  }
}
