import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("dashboard keeps DEMO paper execution isolated from the REAL workspace", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /id="accountModeSwitcher"/);
  assert.match(html, /<option value="DEMO">DEMO · Paper trading<\/option>/);
  assert.match(html, /<option value="REAL">REAL · Broker account<\/option>/);
  assert.match(html, /id="realTradingWorkspace" hidden/);
  assert.match(html, /id="demoSimulator" data-environment="DEMO"/);
  assert.match(html, /id="demoBotSettings" data-environment="DEMO"/);
  assert.match(html, /id="demoScalpingPanel" data-environment="DEMO"/);
  assert.match(html, /data-environment="DEMO" href="\/demo-sandbox\.html"/);
  assert.match(html, /environmentSections\.forEach\(section=>\{section\.hidden=isReal;\}\)/);
  assert.match(html, /REAL mode selected\. All DEMO paper-trading controls are hidden/);
  assert.match(html, /DEMO mode selected\. Website trades use virtual funds and the DEMO paper ledger only/);
  assert.match(html, /title\.includes\("Manual"\)&&!title\.includes\("Manual Review"\)/);
});

test("REAL profile settings have their own risk range and do not overwrite DEMO bot settings", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /profileRisk\.min=demo\?"0\.01":"0\.1";profileRisk\.max=demo\?"0\.25":"2"/);
  assert.match(html, /profileDaily\.min=demo\?"0\.1":"0\.5";profileDaily\.max=demo\?"1":"10"/);
  assert.match(html, /if\(profileMode\.value==="DEMO"\)\{/);
  assert.match(html, /account_mode:"DEMO",max_risk_per_trade_pct:risk/);
  assert.match(html, /Saved to the REAL profile only; no DEMO settings or paper ledger are changed/);
});
