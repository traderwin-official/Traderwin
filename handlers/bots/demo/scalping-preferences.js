export default async function handler(_req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Allow", "POST");
  return res.status(410).json({
    error: "WEBSITE_DEMO_PAPER_RETIRED",
    mode: "BROKER_CONNECTED_DEMO_ONLY",
    message: "Website paper scalping preferences are retired. Broker-connected MT5 scalping will be enabled only after secure pairing and execution acceptance."
  });
}
