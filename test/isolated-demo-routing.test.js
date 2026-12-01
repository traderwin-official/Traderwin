import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL("../" + path, import.meta.url), "utf8");

test("all website DEMO paper-ledger routes use the isolated DEMO data plane", async () => {
  const routes = [
    ["handlers/bots/demo/control.js", ["demo_paper_sessions", "demo_paper_trades", "demo_paper_worker_heartbeats", "demo_paper_emergency_controls", "get_demo_paper_account_balance"]],
    ["handlers/bots/demo/pending-batches.js", ["demo_manual_entry_batches", "demo_paper_sessions", "demo_paper_emergency_controls", "create_demo_manual_entry_batch", "cancel_demo_manual_entry_batch"]],
    ["handlers/bots/demo/close.js", ["demo_paper_trades", "close_demo_paper_trade"]],
    ["handlers/bots/demo/mark.js", ["demo_paper_trades", "demo_paper_sessions", "portfolio_trade_permissions", "mark_demo_paper_trade"]],
    ["handlers/bots/demo/positions.js", ["demo_paper_trades"]],
    ["handlers/bots/demo/history.js", ["demo_paper_sessions", "demo_paper_trades", "get_demo_paper_account_balance"]],
    ["handlers/bots/demo/portfolio-permissions.js", ["demo_paper_sessions", "portfolio_trade_permissions", "portfolio_profit_protection_state"]],
    ["handlers/bots/demo/scalping-feed.js", ["demo_paper_sessions", "demo_scalping_preferences", "scalping_market_ticks", "scalping_signal_events"]],
    ["handlers/bots/emergency/control.js", ["demo_paper_emergency_controls"]]
  ];

  for (const [path, names] of routes) {
    const source = await read(path);
    assert.match(source, /createIsolatedDemoClient/, path + " must create the isolated data client");
    for (const name of names) {
      assert.match(source, new RegExp("demoDb\\.(?:from|rpc)\\([\"']" + name + "[\"']"), path + " must route " + name + " to isolated DEMO");
      assert.doesNotMatch(source, new RegExp("(?<!demo)db\\.(?:from|rpc)\\([\"']" + name + "[\"']"), path + " must not use production for " + name);
    }
  }
});

test("Deriv connection lifecycle mirrors only sanitized metadata into isolated DEMO", async () => {
  for (const path of ["handlers/deriv/callback.js", "handlers/deriv/select-account.js", "handlers/deriv/disconnect.js"]) {
    const source = await read(path);
    assert.match(source, /createIsolatedDemoClient/);
    assert.match(source, /syncDemoWorkerIdentity/);
  }
  const callback = await read("handlers/deriv/callback.js");
  assert.match(callback, /demoDb[\s\S]*?demo_scalping_preferences/);
  const disconnect = await read("handlers/deriv/disconnect.js");
  assert.match(disconnect, /await demoDb[\s\S]*?demo_scalping_preferences/);
});

test("account-mode changes require isolated sync and REAL selection blocks paper entries", async () => {
  const onboarding = await read("onboarding.html");
  assert.match(onboarding, /fetch\("\/api\/demo\/identity-sync"/);
  assert.doesNotMatch(onboarding, /client\.from\("trader_profiles"\)\.update\(values\)/);

  const route = await read("handlers/demo/identity-sync.js");
  assert.match(route, /createIsolatedDemoClient/);
  assert.match(route, /entries_blocked: true/);
  assert.match(route, /realTradingEnabled: false/);

  const bridge = await read("lib/isolated-demo-client.js");
  assert.match(bridge, /profile\.account_mode !== "DEMO"/);
  assert.match(bridge, /paper_execution_enabled: false/);
  assert.match(bridge, /entries_blocked: true/);
});

test("retired website-paper preference route no longer touches the isolated paper ledger", async () => {
 const source = await read("handlers/bots/demo/scalping-preferences.js");
 assert.match(source,/status\(410\)/);
 assert.match(source,/WEBSITE_DEMO_PAPER_RETIRED/);
 assert.doesNotMatch(source,/createIsolatedDemoClient/);\n assert.equal(source.includes("demoDb.from("),false);
});
