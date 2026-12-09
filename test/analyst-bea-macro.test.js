import test from "node:test";
import assert from "node:assert/strict";
import { loadBeaPceMacroObservations } from "../lib/analyst-bea-macro.js";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const KEY = "12345678-1234-1234-1234-123456789012";

function response(data = [
  { LineNumber: "1", LineDescription: "Personal consumption expenditures (PCE) price index", TimePeriod: "2026M10", DataValue: "123.4", UNIT: "Index" },
  { LineNumber: "2", LineDescription: "Personal consumption expenditures excluding food and energy (PCE price index)", TimePeriod: "2026M10", DataValue: "120.1", UNIT: "Index" },
  { LineNumber: "3", LineDescription: "Personal consumption expenditures, current dollars", TimePeriod: "2026M10", DataValue: "1000.0", UNIT: "Billions" },
  { LineNumber: "4", LineDescription: "Personal consumption expenditures (PCE) price index", TimePeriod: "2027M01", DataValue: "999.9", UNIT: "Index" }
]) {
  return { ok: true, headers: { get: () => "application/json" },
    json: async () => ({ BEAAPI: { Results: { Data: data } } }) };
}

test("BEA adapter is inert without a valid server-side key", async () => {
  let calls = 0;
  const result = await loadBeaPceMacroObservations({ now: NOW, env: {}, fetchImpl: async () => { calls++; } });
  assert.equal(result.status, "UNAVAILABLE");
  assert.equal(result.executionAuthorized, false);
  assert.equal(calls, 0);
});

test("BEA adapter requests bounded official monthly NIPA price-index data", async () => {
  let requested;
  const result = await loadBeaPceMacroObservations({
    now: NOW, env: { MARKET_ANALYST_BEA_API_KEY: KEY },
    fetchImpl: async url => { requested = new URL(url); return response(); }
  });
  assert.equal(requested.origin, "https://apps.bea.gov");
  assert.equal(requested.searchParams.get("method"), "GetData");
  assert.equal(requested.searchParams.get("DatasetName"), "NIPA");
  assert.equal(requested.searchParams.get("TableName"), "T20304");
  assert.equal(requested.searchParams.get("Frequency"), "M");
  assert.equal(requested.searchParams.get("Year"), "2025,2026");
  assert.equal(result.status, "AVAILABLE");
  assert.equal(result.observations.length, 2);
  assert.equal(result.observations[0].category, "PCE_INFLATION");
  assert.equal(result.observations[1].category, "CORE_PCE_INFLATION");
  assert.ok(result.observations.every(item => item.observationPeriod === "2026-M10"));
  assert.equal(result.executionAuthorized, false);
});

test("BEA errors, invalid content types and empty relevant rows remain unavailable", async () => {
  const error = await loadBeaPceMacroObservations({
    now: NOW, env: { MARKET_ANALYST_BEA_API_KEY: KEY },
    fetchImpl: async () => ({ ok: true, headers: { get: () => "application/json" },
      json: async () => ({ BEAAPI: { Results: { Error: [{ ErrorMsg: "invalid key" }] } } }) })
  });
  const badType = await loadBeaPceMacroObservations({
    now: NOW, env: { MARKET_ANALYST_BEA_API_KEY: KEY },
    fetchImpl: async () => ({ ok: true, headers: { get: () => "text/html" } })
  });
  const empty = await loadBeaPceMacroObservations({
    now: NOW, env: { MARKET_ANALYST_BEA_API_KEY: KEY },
    fetchImpl: async () => response([])
  });
  assert.equal(error.status, "UNAVAILABLE");
  assert.equal(badType.status, "UNAVAILABLE");
  assert.equal(empty.status, "UNAVAILABLE");
});

test("BEA adapter ignores missing-value sentinels and malformed periods", async () => {
  const result = await loadBeaPceMacroObservations({
    now: NOW, env: { MARKET_ANALYST_BEA_API_KEY: KEY },
    fetchImpl: async () => response([
      { LineNumber: "1", LineDescription: "Personal consumption expenditures (PCE) price index", TimePeriod: "2026M10", DataValue: "", UNIT: "Index" },
      { LineNumber: "2", LineDescription: "Personal consumption expenditures (PCE) price index", TimePeriod: "2026M09", DataValue: "(NA)", UNIT: "Index" },
      { LineNumber: "3", LineDescription: "Personal consumption expenditures (PCE) price index", TimePeriod: "2026M08", DataValue: "123.0", UNIT: "Index" },
      { LineNumber: "4", LineDescription: "Personal consumption expenditures (PCE) price index", TimePeriod: "2026M13", DataValue: "456.0", UNIT: "Index" }
    ])
  });
  assert.equal(result.status, "AVAILABLE");
  assert.equal(result.observations.length, 1);
  assert.equal(result.observations[0].observationPeriod, "2026-M08");
});

test("analyst route includes BEA observations only in research context", async () => {
  const { readFile } = await import("node:fs/promises");
  const route = await readFile(new URL("../handlers/analysis/market.js", import.meta.url), "utf8");
  const summary = await readFile(new URL("../lib/analyst-research-summary.js", import.meta.url), "utf8");
  assert.match(route, /loadBeaPceMacroObservations\(\)/);
  assert.match(route, /beaMacro,/);
  assert.match(summary, /official_bea_macro/);
  assert.match(summary, /officialBeaObservations/);
  assert.match(summary, /contextOnly: true/);
});
