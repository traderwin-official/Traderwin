import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

test("Trade DEMO entry opens the broker-connected terminal and legacy website paper terminal is hidden",async()=>{
 const index=await readFile(new URL("../index.html",import.meta.url),"utf8");
 const demo=await readFile(new URL("../demo.html",import.meta.url),"utf8");
 assert.match(index,/href="\/demo\.html"/);
 assert.match(index,/Connect your broker DEMO terminal/);
 assert.match(index,/MT5 EXECUTION GATED/);
 assert.doesNotMatch(index,/Orders are sent to your MT5 terminal after account verification/);
 assert.match(index,/#demoSimulator\{display:none!important\}/);
 const retirementStyle=index.match(/\/\* Broker-connected DEMO[\s\S]*?#demoSimulator\{display:none!important\}/)?.[0]||"";
 assert.ok(retirementStyle.includes("\\n")===false,"retirement CSS must use real line breaks, not literal backslash-n text");
 assert.match(demo,/Broker-connected demo terminal/);
 assert.match(demo,/MT5 terminal not connected/);
 assert.match(demo,/secure pairing is not yet available/);
 assert.match(demo,/Wait for Young Tiger FX to provide its secure pairing flow/);
 assert.match(demo,/Do not install the bridge EA, guess a server address/);
 assert.match(demo,/No paper-trading fallback is used/);
 assert.match(demo,/id="startBot" disabled/);
 assert.match(demo,/id="stopBot" class="secondary" disabled/);
 assert.equal((demo.match(/<button\\b/g)||[]).length,2,"scalping page must expose only Start Bot and Stop Bot");
 assert.doesNotMatch(demo,/<input\\b|<select\\b|<textarea\\b|Manual Trading/i);
 assert.doesNotMatch(demo,/id="demoVirtualBalance"|id="recordPaperTrade"|id="paperTradeId"|demo_paper_sessions|open_demo_paper_trade/i);
});

test("retired browser-only practice sandbox redirects to broker-connected DEMO",async()=>{
 const index=await readFile(new URL("../index.html",import.meta.url),"utf8");
 const sandbox=await readFile(new URL("../demo-sandbox.html",import.meta.url),"utf8");
 assert.doesNotMatch(index,/href="\/demo-sandbox\.html"/);
 assert.match(sandbox,/window\.location\.replace\("\/demo\.html"\)/);
 assert.match(sandbox,/http-equiv="refresh" content="0;url=\/demo\.html"/);
 assert.doesNotMatch(sandbox,/virtual balance|Open virtual position|reset practice account/i);
});

test("REAL order execution remains explicitly locked on broker DEMO page",async()=>{
 const demo=await readFile(new URL("../demo.html",import.meta.url),"utf8");
 assert.match(demo,/REAL/);
 assert.match(demo,/remains locked/);
});
