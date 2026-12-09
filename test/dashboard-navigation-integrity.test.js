import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Young Tiger FX dashboard and core trading destinations remain uniquely addressable", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map(match => match[1]);
  const counts = new Map();
  for (const id of ids) counts.set(id, (counts.get(id) || 0) + 1);
  const duplicates = [...counts].filter(([, count]) => count > 1).map(([id]) => id);
  assert.deepEqual(duplicates, [], "duplicate HTML IDs can send dashboard shortcuts or script lookups to the wrong section");

  for (const id of [
    "dashboardHub",
    "smart-analyst",
    "demoSimulator",
    "demoScalpingPanel",
    "livePositionsMonitor"
  ]) {
    assert.equal(counts.get(id), 1, `expected exactly one #${id} destination`);
  }
});

test("dashboard shortcuts resolve to the existing DEMO, Analyst and portfolio sections", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const hubStart = html.indexOf('<section class="dashboard-hub" id="dashboardHub"');
  const hubEnd = html.indexOf("</section>", hubStart);
  assert.ok(hubStart >= 0 && hubEnd > hubStart, "dashboard shortcut hub must exist");
  const hub = html.slice(hubStart, hubEnd);
  const ids = new Set([...html.matchAll(/\bid=["']([^"']+)["']/g)].map(match => match[1]));

  for (const target of [
    "#demoSimulator",
    "#demoScalpingPanel",
    "#analysis",
    "#signals",
    "#academy",
    "#membership",
    "#payments"
  ]) {
    assert.ok(hub.includes(`href="${target}"`), `dashboard should retain shortcut ${target}`);
    assert.ok(ids.has(target.slice(1)), `dashboard shortcut ${target} must resolve to a real section`);
  }
});

test("Smart Analyst retains its live-analysis and external-evidence status regions", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /id="runSmartAnalysis"/);
  assert.match(html, /id="smartAnalysisStatus"/);
  assert.match(html, /id="smartAnalysisResult"/);
  assert.match(html, /id="smartExternalFactors"/);
  assert.match(html, /UNKNOWN\/UNAVAILABLE/);
});

test("every same-page fragment link in the main dashboard resolves to an existing element", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const ids = new Set([...html.matchAll(/\\bid=["']([^"']+)["']/g)].map(match => match[1]));
  const fragments = [...html.matchAll(/\\bhref=["']#([^"']+)["']/g)].map(match => match[1]);
  const missing = [...new Set(fragments.filter(target => !ids.has(target)))];
  assert.deepEqual(missing, [], "broken in-page navigation links should be corrected before preview");
});
