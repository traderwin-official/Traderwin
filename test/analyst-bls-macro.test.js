import test from "node:test";
import assert from "node:assert/strict";
import { loadBlsMacroObservations } from "../lib/analyst-bls-macro.js";
import { readFile } from "node:fs/promises";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const KEY = "bls-registration-key-for-test-only";
const IDS = ["CUSR0000SA0", "CUSR0000SA0L1E", "LNS14000000", "CES0000000001", "CES0500000003"];

function response(series = IDS.map((seriesID, index) => ({
  seriesID,
  data: [
    { year: "2026", period: "M10", periodName: "October", value: String(300 + index), footnotes: [] },
    { year: "2026", period: "M09", periodName: "September", value: String(290 + index), footnotes: [] }
  ]
}))) {
  return {
    ok: true,
    headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
    json: async () => ({ status: "REQUEST_SUCCEEDED", Results: { series } })
  };
}

test("BLS adapter uses public v1 without a key and never requires manual registration", async () => {
  let calls = 0;
  const result = await loadBlsMacroObservations({
    now: NOW, env: {}, cache: false,
    fetchImpl: async (url, options) => {
      calls++;
      assert.equal(url, "https://api.bls.gov/publicAPI/v1/timeseries/data/");
      const body = JSON.parse(options.body);
      assert.equal(body.registrationkey, undefined);
      assert.deepEqual(body.seriesid, IDS);
      return response();
    }
  });
  assert.equal(result.status, "AVAILABLE");
  assert.equal(result.apiVersion, "1.0_PUBLIC_UNREGISTERED");
  assert.equal(result.observations.length, 5);
  assert.equal(result.executionAuthorized, false);
  assert.equal(calls, 1);
});

test("BLS adapter requests only the fixed official macro series and normalizes latest monthly observations", async () => {
  let request;
  const result = await loadBlsMacroObservations({
    now: NOW, env: { MARKET_ANALYST_BLS_API_KEY: KEY }, cache: false,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return response();
    }
  });
  assert.equal(request.url, "https://api.bls.gov/publicAPI/v2/timeseries/data/");
  assert.equal(request.options.method, "POST");
  const body = JSON.parse(request.options.body);
  assert.deepEqual(body.seriesid, IDS);
  assert.equal(body.registrationkey, KEY);
  assert.equal(body.startyear, "2025");
  assert.equal(body.endyear, "2026");
  assert.equal(result.status, "AVAILABLE");
  assert.equal(result.apiVersion, "2.0_REGISTERED");
  assert.equal(result.observations.length, 5);
  assert.ok(result.observations.every(item => item.observationPeriod === "2026-M10"));
  assert.equal(result.observations[0].value, 300);
  assert.equal(result.executionAuthorized, false);
  assert.match(result.limitation, /do not establish a live event window/);
  assert.match(result.attribution, /cannot vouch/);
});

test("partial BLS series response stays PARTIAL and does not manufacture missing values", async () => {
  const result = await loadBlsMacroObservations({
    now: NOW, env: { MARKET_ANALYST_BLS_API_KEY: KEY }, cache: false,
    fetchImpl: async () => response(IDS.slice(0, 2).map(seriesID => ({
      seriesID, data: [{ year: "2026", period: "M10", value: "123" }]
    })))
  });
  assert.equal(result.status, "PARTIAL");
  assert.equal(result.observations.length, 2);
  assert.equal(result.seriesReturned, 2);
});

test("malformed and failed provider responses remain unavailable", async () => {
  const invalid = await loadBlsMacroObservations({
    now: NOW, env: { MARKET_ANALYST_BLS_API_KEY: KEY }, cache: false,
    fetchImpl: async () => ({ ok: true, headers: { get: () => "application/json" }, json: async () => ({ status: "REQUEST_FAILED" }) })
  });
  const badHttp = await loadBlsMacroObservations({
    now: NOW, env: { MARKET_ANALYST_BLS_API_KEY: KEY }, cache: false,
    fetchImpl: async () => ({ ok: false, headers: { get: () => "text/html" } })
  });
  assert.equal(invalid.status, "UNAVAILABLE");
  assert.equal(badHttp.status, "UNAVAILABLE");
});

test("analyst route keeps BLS observations outside the trade gate and exposes them in source audit", async () => {
  const [route, summary] = await Promise.all([
    readFile(new URL("../handlers/analysis/market.js", import.meta.url), "utf8"),
    readFile(new URL("../lib/analyst-research-summary.js", import.meta.url), "utf8")
  ]);
  assert.match(route, /loadBlsMacroObservations\(\)/);
  assert.match(route, /officialMacroPromise/);
  assert.match(route, /officialMacro,/);
  assert.match(summary, /officialMacroObservations/);
  assert.match(summary, /official_bls_macro/);
  assert.match(summary, /authorized: false/);
});


test("future-dated BLS observations are ignored rather than selected as the latest macro value", async () => {
  const result = await loadBlsMacroObservations({
    now: NOW, env: { MARKET_ANALYST_BLS_API_KEY: KEY }, cache: false,
    fetchImpl: async () => response(IDS.map(seriesID => ({
      seriesID,
      data: [
        { year: "2027", period: "M01", value: "9999" },
        { year: "2026", period: "M10", value: "300" }
      ]
    })))
  });
  assert.equal(result.status, "AVAILABLE");
  assert.ok(result.observations.every(item => item.observationPeriod === "2026-M10"));
  assert.ok(result.observations.every(item => item.value === 300));
});
