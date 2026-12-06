// Single Vercel function dispatching the existing API routes.
// Individual handlers live outside /api so Vercel deploys only this entry point.
import h0 from "../handlers/admin/bot-license-fulfill.js";
import h1 from "../handlers/admin/instruments.js";
import h2 from "../handlers/analysis/market.js";
import h3 from "../handlers/analysis/strategy.js";
import h4 from "../handlers/bot-license/activate.js";
import h5 from "../handlers/bot-shop-status.js";
import h6 from "../handlers/bot-shop.js";
import h12 from "../handlers/bots/emergency/control.js";
import h13 from "../handlers/callback.js";
import h14 from "../handlers/cron/bot-license-delivery.js";
import h17 from "../handlers/deriv/account-snapshot.js";
import h18 from "../handlers/deriv/accounts.js";
import h19 from "../handlers/deriv/active-symbols.js";
import h20 from "../handlers/deriv/callback.js";
import h21 from "../handlers/deriv/disconnect.js";
import h22 from "../handlers/deriv/proposal.js";
import h23 from "../handlers/deriv/select-account.js";
import h24 from "../handlers/deriv/start.js";
import h25 from "../handlers/deriv/status.js";
import h26 from "../handlers/payments/mpesa/bot-shop-callback.js";
import h27 from "../handlers/payments/mpesa/callback.js";
import h28 from "../handlers/payments/mpesa/status.js";
import h29 from "../handlers/payments/mpesa/stk-push.js";
import h30 from "../handlers/subscriptions/status.js";
import h36 from "../handlers/mt5/pairing.js";
import h37 from "../handlers/mt5/control.js";
import h38 from "../handlers/mt5/status.js";
import h39 from "../handlers/mt5/scalping-settings.js";
import h40 from "../handlers/bot-license/market-gate.js";
import h41 from "../handlers/bot-license/scalping-decision.js";
import h42 from "../handlers/admin/bot-license-transfer.js";

const retiredDemoPaper = (_req, res) => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  return res.status(410).json({
    error: "WEBSITE_DEMO_PAPER_RETIRED",
    mode: "BROKER_CONNECTED_DEMO_ONLY",
    message: "Website paper DEMO is retired. Use the broker-connected DEMO terminal; order execution remains gated until MT5 pairing and end-to-end testing are complete."
  });
};

const ROUTES = {
  "/api/admin/bot-license-fulfill": h0,
  "/api/admin/bot-license-transfer": h42,
  "/api/admin/instruments": h1,
  "/api/analysis/market": h2,
  "/api/analysis/strategy": h3,
  "/api/bot-license/activate": h4,
  "/api/bot-license/market-gate": h40,
  "/api/bot-license/scalping-decision": h41,
  "/api/bot-shop-status": h5,
  "/api/bot-shop": h6,
  "/api/bots/demo/close": retiredDemoPaper,
  "/api/bots/demo/history": retiredDemoPaper,
  "/api/bots/demo/positions": retiredDemoPaper,
  "/api/bots/demo/pending-batches": retiredDemoPaper,
  "/api/bots/demo/scalping-feed": retiredDemoPaper,
  "/api/bots/demo/scalping-preferences": retiredDemoPaper,
  "/api/bots/demo/control": retiredDemoPaper,
  "/api/bots/demo/mark": retiredDemoPaper,
  "/api/bots/demo/portfolio-permissions": retiredDemoPaper,
  "/api/bots/demo/trade": retiredDemoPaper,
  "/api/bots/emergency/control": h12,
  "/api/callback": h13,
  "/api/cron/bot-license-delivery": h14,
  "/api/cron/demo-auto-worker": retiredDemoPaper,
  "/api/demo/sessions": retiredDemoPaper,
  "/api/demo/identity-sync": retiredDemoPaper,
  "/api/deriv/account-snapshot": h17,
  "/api/deriv/accounts": h18,
  "/api/deriv/active-symbols": h19,
  "/api/deriv/callback": h20,
  "/api/deriv/disconnect": h21,
  "/api/deriv/proposal": h22,
  "/api/deriv/select-account": h23,
  "/api/deriv/start": h24,
  "/api/deriv/status": h25,
  "/api/payments/mpesa/bot-shop-callback": h26,
  "/api/payments/mpesa/callback": h27,
  "/api/payments/mpesa/status": h28,
  "/api/payments/mpesa/stk-push": h29,
  "/api/subscriptions/status": h30,
  "/api/mt5/pairing": h36,
  "/api/mt5/control": h37,
  "/api/mt5/status": h38,
  "/api/mt5/scalping-settings": h39,
};

export default async function handler(req, res) {
  const routeParam = req.query?.__vercel_route;
  const routePath = Array.isArray(routeParam) ? routeParam.join("/") : String(routeParam || "");
  const pathname = routePath ? "/api/" + routePath.split("/").filter(Boolean).join("/") : "";
  const route = ROUTES[pathname];
  if (!route) return res.status(404).json({ error: "API route not found." });
  return route(req, res);
}
