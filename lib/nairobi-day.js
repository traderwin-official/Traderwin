const TIME_ZONE = "Africa/Nairobi";
const KENYA_OFFSET = "+03:00";

export function getNairobiDayWindow(now = new Date()) {
  const instant = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(instant.getTime())) throw new TypeError("A valid date is required.");
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(instant);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const dayKey = `${values.year}-${values.month}-${values.day}`;
  const start = new Date(`${dayKey}T00:00:00${KENYA_OFFSET}`);
  return {
    dayKey,
    timeZone: TIME_ZONE,
    startIso: start.toISOString()
  };
}
