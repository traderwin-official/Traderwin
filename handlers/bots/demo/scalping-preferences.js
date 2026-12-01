/**
 * Legacy website-paper scalping preferences are retired.
 * DEMO trading is being moved to the verified broker-connected MT5 terminal.
 * This endpoint intentionally performs no database reads or writes and cannot
 * enable, resume or create virtual paper trades.
 */
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Allow", "POST");
  if (req.method !== "POST") return res.status(405).json({error: "Method not allowed."});
  return res.status(410).json({
    error: "Website DEMO paper scalping has been retired. Connect and verify your broker DEMO terminal in the broker-connected DEMO workspace. No paper-trading fallback is available.",
    code: "WEBSITE_DEMO_PAPER_RETIRED",
    execution: "BROKER_CONNECTED_DEMO_ONLY"
  });
}
