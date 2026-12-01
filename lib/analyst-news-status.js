/** Combine independent news and economic-calendar risk states without treating missing data as clear. */
export function combineAnalystNewsStatus(newsRisk, calendarRisk) {
  const news = String(newsRisk?.status || "UNKNOWN").trim().toUpperCase();
  const calendar = String(calendarRisk?.status || "UNKNOWN").trim().toUpperCase();
  if (news === "BLACKOUT" || calendar === "BLACKOUT") return "BLACKOUT";
  if (news === "CLEAR" && calendar === "CLEAR") return "CLEAR";
  return "UNKNOWN";
}
