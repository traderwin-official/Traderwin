export function combineMarketRiskStatus(newsStatus, calendarStatus) {
  const news = String(newsStatus || "").trim().toUpperCase();
  const calendar = String(calendarStatus || "").trim().toUpperCase();
  if (news === "BLACKOUT" || calendar === "BLACKOUT") return "BLACKOUT";
  if (news === "CLEAR" && calendar === "CLEAR") return "CLEAR";
  return "UNKNOWN";
}
