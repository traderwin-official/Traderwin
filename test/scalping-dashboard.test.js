import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

test("DEMO scalping is controlled by one automated start/stop pair",async()=>{
 const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
 assert.match(html,/id="demoScalpingPanel"/);
 assert.match(html,/id="startScalpingBot" disabled>Start Bot/);
 assert.match(html,/id="stopScalpingBot" disabled>Stop Bot/);
 assert.match(html,/AUTOMATED · DEMO ONLY/);
 assert.match(html,/action:"ENABLE_PAPER_EXECUTION"/);
 assert.match(html,/action:"DISABLE"/);
 assert.match(html,/Existing paper positions will remain managed to their exits/);
 assert.match(html,/No Deriv broker orders or REAL trades are sent/);
 assert.match(html,/maximum 15 concurrent positions/);
 assert.match(html,/closes fully at its final target or stop-loss/);
});

test("Trade DEMO opens one focused workspace without repeated dashboard sections",async()=>{
 const html=await readFile(new URL("../index.html",import.meta.url),"utf8");
 assert.match(html,/<a href="#demoSimulator">Trade DEMO<\/a>/);
 assert.match(html,/<a class="dashboard-action" href="#demoSimulator">[\s\S]*?Trade DEMO/);
 assert.match(html,/body\.demo-focus-mode main>section:not\(#bots\)/);
 assert.match(html,/body\.demo-focus-mode #bots> :not\(#demoSimulator\)/);
 assert.match(html,/Back to dashboard/);
 assert.match(html,/syncDemoFocus/);
 assert.match(html,/body\.demo-focus-mode #demoSimulator> :not\(\.demo-focus-back\):not\(#demoScalpingPanel\)/);
 assert.match(html,/currentSession\?\.instrument\|\|"XAUUSD"/);
 assert.match(html,/action:"START",instrument:currentSession/);
});
