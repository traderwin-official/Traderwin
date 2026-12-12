import test from "node:test";
import assert from "node:assert/strict";
import { loadOfficialFomcSchedule } from "../lib/analyst-fomc-schedule.js";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const html = `
<html><body>
<h3>2026 FOMC Meetings</h3>
<div>January</div><div>27-28</div>
<div>March</div><div>17-18</div><div>Minutes: (Released February 18, 2026)</div>
<div>April</div><div>28-29</div>
<div>June</div><div>16-17</div>
<div>July</div><div>28-29</div>
<div>September</div><div>15-16</div>
<div>October</div><div>27-28</div>
<div>December</div><div>8-9</div>
<h3>2027 FOMC Meetings</h3>
<div>January</div><div>26-27</div>
<div>March</div><div>16-17</div>
<div>April</div><div>27-28</div>
<div>June</div><div>8-9</div>
<div>July</div><div>27-28</div>
<div>September</div><div>14-15</div>
<div>October</div><div>26-27</div>
<div>November</div><div>16-17</div>
<p>Note: Dates are tentative.</p>
</body></html>`;

test("official FOMC schedule parses future date ranges without inventing times", async () => {
  let requested;
  const result = await loadOfficialFomcSchedule({
    now: NOW,
    fetchImpl: async url => {
      requested = url;
      return { ok: true, headers: { get: () => "text/html; charset=utf-8" }, text: async () => html };
    }
  });
  assert.equal(requested, "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm");
  assert.equal(result.status, "AVAILABLE");
  assert.ok(result.meetings.some(item => item.startDate === "2026-12-08" && item.endDate === "2026-12-09"));
  assert.ok(result.meetings.some(item => item.startDate === "2027-01-26" && item.endDate === "2027-01-27"));
  assert.ok(!result.meetings.some(item => item.startDate === "2026-02-18"));
  assert.ok(result.meetings.every(item => item.timeMode === "DATE_RANGE" && item.tentative));
  assert.equal(result.executionAuthorized, false);
});

test("FOMC parser fails closed on incomplete pages and invalid response types", async () => {
  const incomplete = await loadOfficialFomcSchedule({
    now: NOW, fetchImpl: async () => ({ ok: true, headers: { get: () => "text/html" }, text: async () => "<html>not a calendar</html>" })
  });
  const badType = await loadOfficialFomcSchedule({
    now: NOW, fetchImpl: async () => ({ ok: true, headers: { get: () => "application/json" } })
  });
  assert.equal(incomplete.status, "UNAVAILABLE");
  assert.equal(badType.status, "UNAVAILABLE");
});


test("FOMC date-range policy blacks out both active U.S. Eastern meeting dates only", async () => {
  const { getFomcDateRangeRisk } = await import("../lib/analyst-fomc-schedule.js");
  const schedule = {
    status: "AVAILABLE", checkedAt: "2027-01-20T12:00:00.000Z",
    meetings: [{ startDate: "2027-01-26", endDate: "2027-01-27" }]
  };
  const firstDay = getFomcDateRangeRisk({ schedule, now: Date.parse("2027-01-26T12:00:00-05:00") });
  const secondDay = getFomcDateRangeRisk({ schedule, now: Date.parse("2027-01-27T12:00:00-05:00") });
  const before = getFomcDateRangeRisk({ schedule, now: Date.parse("2027-01-25T12:00:00-05:00") });
  assert.equal(firstDay.status, "BLACKOUT");
  assert.equal(secondDay.status, "BLACKOUT");
  assert.equal(firstDay.events[0].timeMode, "DATE_RANGE");
  assert.equal(before, null);
});
