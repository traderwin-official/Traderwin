import test from "node:test";
import assert from "node:assert/strict";
import { loadTreasuryYieldContext } from "../lib/analyst-treasury-yields.js";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");

function xml(date, value, field) {
  const previousDate = new Date(Date.parse(date + "T00:00:00.000Z") - 86400000).toISOString().slice(0, 10);
  return `<?xml version="1.0"?><feed>
<entry><content><m:properties>
<d:NEW_DATE m:type="Edm.DateTime">${date}T00:00:00</d:NEW_DATE>
<d:${field} m:type="Edm.Double">${value}</d:${field}>
</m:properties></content></entry>
<entry><content><m:properties>
<d:NEW_DATE m:type="Edm.DateTime">${previousDate}T00:00:00</d:NEW_DATE>
<d:${field} m:type="Edm.Double">${value - 0.02}</d:${field}>
</m:properties></content></entry></feed>`;
}

function response(body) {
  return { ok: true, headers: { get: () => "application/atom+xml" }, text: async () => body };
}

test("Treasury adapter joins nominal BC_10YEAR and real TC_10YEAR by matching date", async () => {
  const urls = [];
  const result = await loadTreasuryYieldContext({
    now: NOW,
    fetchImpl: async url => {
      urls.push(new URL(url));
      const isReal = url.includes("daily_treasury_real_yield_curve");
      return response(isReal
        ? xml("2026-12-08", 2.7, "TC_10YEAR")
        : xml("2026-12-08", 4.2, "BC_10YEAR"));
    }
  });
  assert.equal(urls.length, 2);
  assert.ok(urls.every(url => url.searchParams.get("field_tdr_date_value_month") === "202612"));
  assert.equal(result.status, "AVAILABLE");
  assert.equal(result.observationDate, "2026-12-08");
  assert.equal(result.observations.at(-1).nominal10YearPercent, 4.2);
  assert.equal(result.observations.at(-1).real10YearPercent, 2.7);
  assert.equal(result.executionAuthorized, false);
});

test("Treasury adapter rejects future, unmatched, stale and malformed observations", async () => {
  const future = await loadTreasuryYieldContext({
    now: NOW,
    fetchImpl: async url => response(xml("2027-01-01", 4,
      url.includes("daily_treasury_real_yield_curve") ? "TC_10YEAR" : "BC_10YEAR"))
  });
  const unmatched = await loadTreasuryYieldContext({
    now: NOW,
    fetchImpl: async url => {
      const isReal = url.includes("daily_treasury_real_yield_curve");
      return response(xml(isReal ? "2026-12-06" : "2026-12-08", 4,
        isReal ? "TC_10YEAR" : "BC_10YEAR"));
    }
  });
  const stale = await loadTreasuryYieldContext({
    now: NOW,
    fetchImpl: async url => response(xml("2026-11-01", 4,
      url.includes("daily_treasury_real_yield_curve") ? "TC_10YEAR" : "BC_10YEAR"))
  });
  const badType = await loadTreasuryYieldContext({
    now: NOW, fetchImpl: async () => ({ ok: true, headers: { get: () => "text/html" } })
  });
  assert.equal(future.status, "UNAVAILABLE");
  assert.equal(unmatched.reason, "TREASURY_MATCHING_10Y_OBSERVATIONS_MISSING");
  assert.equal(stale.reason, "TREASURY_YIELD_OBSERVATION_STALE");
  assert.equal(badType.status, "UNAVAILABLE");
});
