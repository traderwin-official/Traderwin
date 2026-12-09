const MONTHS = Object.freeze({
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12
});
const unavailable = reason => ({
  status: "UNAVAILABLE", provider: "FEDERAL_RESERVE_FOMC",
  reason, checkedAt: null, meetings: [], executionAuthorized: false,
  limitation: "The official FOMC schedule is date-only/tentative context and never certifies complete economic-calendar clearance."
});

/**
 * Reads the Federal Reserve's published FOMC meeting calendar.
 * Only month headings followed by a two-day range are accepted. Minutes-release
 * dates and unrelated dates elsewhere on the page are deliberately ignored.
 */
export async function loadOfficialFomcSchedule({ now = Date.now(), fetchImpl = globalThis.fetch } = {}) {
  if (!Number.isFinite(now) || typeof fetchImpl !== "function") return unavailable("INVALID_RUNTIME");
  try {
    const response = await fetchImpl("https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm", {
      method: "GET", headers: { Accept: "text/html" }, signal: AbortSignal.timeout(5000)
    });
    if (!response?.ok || !String(response.headers?.get?.("content-type") || "").toLowerCase().includes("text/html")) {
      return unavailable("FED_HTTP_OR_CONTENT_TYPE_FAILURE");
    }
    const html = await response.text();
    if (typeof html !== "string" || html.length < 100) return unavailable("FED_CALENDAR_EMPTY");
    const lines = html
      .replace(/<!--[\\s\\S]*?-->/g, " ")
      .replace(/<(script|style)[^>]*>[\\s\\S]*?<\\/\\1>/gi, " ")
      .replace(/<[^>]+>/g, "\\n")
      .replace(/&nbsp;|&#160;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&#8211;|&ndash;/gi, "-")
      .replace(/&#8212;|&mdash;/gi, "-")
      .split(/\\r?\\n/)
      .map(line => line.replace(/\\s+/g, " ").trim())
      .filter(Boolean);
    const today = new Date(now).toISOString().slice(0, 10);
    const meetings = [];
    for (let index = 0; index < lines.length; index++) {
      const heading = lines[index].match(/^(20\\d{2}) FOMC Meetings$/i);
      if (!heading) continue;
      const year = Number(heading[1]);
      for (let cursor = index + 1; cursor < lines.length; cursor++) {
        if (/^20\\d{2} FOMC Meetings$/i.test(lines[cursor]) || /^Note:/i.test(lines[cursor])) break;
        let monthName = null, rangeText = null;
        const sameLine = lines[cursor].match(/^([A-Za-z]+)\\s+(\\d{1,2}\\s*[-–]\\s*\\d{1,2}\\*?)$/);
        if (sameLine && MONTHS[sameLine[1].toLowerCase()]) {
          monthName = sameLine[1].toLowerCase();
          rangeText = sameLine[2];
        } else if (MONTHS[lines[cursor].toLowerCase()]) {
          monthName = lines[cursor].toLowerCase();
          for (let look = cursor + 1; look < Math.min(cursor + 4, lines.length); look++) {
            if (/^Statement:|^Minutes:|^Implementation Note|^Press Conference/i.test(lines[look])) break;
            if (/^\\d{1,2}\\s*[-–]\\s*\\d{1,2}\\*?$/.test(lines[look])) {
              rangeText = lines[look];
              cursor = look;
              break;
            }
          }
        }
        if (!monthName || !rangeText) continue;
        const range = rangeText.match(/^(\\d{1,2})\\s*[-–]\\s*(\\d{1,2})\\*?$/);
        if (!range) continue;
        const month = MONTHS[monthName], firstDay = Number(range[1]), lastDay = Number(range[2]);
        const start = new Date(Date.UTC(year, month - 1, firstDay));
        const end = new Date(Date.UTC(year, month - 1, lastDay));
        if (start.getUTCFullYear() !== year || start.getUTCMonth() !== month - 1 ||
            end.getUTCFullYear() !== year || end.getUTCMonth() !== month - 1 || lastDay < firstDay) continue;
        const startDate = start.toISOString().slice(0, 10);
        const endDate = end.toISOString().slice(0, 10);
        if (endDate < today) continue;
        meetings.push({
          id: "FOMC-" + startDate,
          name: "Federal Open Market Committee meeting",
          startDate, endDate, timeMode: "DATE_RANGE",
          tentative: true, impact: "CRITICAL", currency: "USD",
          source: "Federal Reserve Board",
          sourceUrl: "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
          note: "Official published meeting dates; no exact decision time inferred."
        });
      }
    }
    meetings.sort((a, b) => a.startDate.localeCompare(b.startDate));
    if (meetings.length < 4) return unavailable("FED_CALENDAR_PARSE_INCOMPLETE");
    return {
      status: "AVAILABLE", provider: "FEDERAL_RESERVE_FOMC",
      checkedAt: new Date(now).toISOString(), meetings: meetings.slice(0, 16),
      executionAuthorized: false,
      limitation: "FOMC meeting dates are tentative/date-range schedule context. This feed does not cover CPI, PCE, labour releases or unscheduled policy actions and never establishes calendar CLEAR."
    };
  } catch {
    return unavailable("FED_CALENDAR_REQUEST_OR_PARSE_FAILED");
  }
}
