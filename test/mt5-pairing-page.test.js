import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

test("MT5 pairing is a separate authenticated DEMO-only setup page",async()=>{
 const page=await readFile(new URL("../mt5-connect.html",import.meta.url),"utf8");
 const trade=await readFile(new URL("../demo.html",import.meta.url),"utf8");
 const dashboard=await readFile(new URL("../index.html",import.meta.url),"utf8");
 assert.match(trade,/href="\/mt5-connect\.html"/);
 assert.match(page,/\/api\/mt5\/pairing/);
 assert.match(page,/client\.auth\.getSession\(\)/);
 assert.match(page,/Authorization":"Bearer "\+accessToken/);
 assert.match(page,/accountMode:"DEMO"/);
 assert.match(page,/action:"START"/);
 assert.match(page,/result\.accountMode!=="DEMO"/);
 assert.match(page,/result\.orderSubmissionEnabled!==false/);
 assert.match(page,/result\.tokenShownOnce!==true/);
 assert.match(page,/terminalToken/);
 assert.match(page,/bridgeUrl/);
 assert.doesNotMatch(page,/<input[^>]+type=["']password/i);
 assert.doesNotMatch(page,/accountMode:"REAL"|accountMode\s*=\s*["']REAL["']/);
 assert.doesNotMatch(page,/localStorage|sessionStorage/);
 assert.match(page,/No broker password requested/);
 assert.match(page,/does not place trades or enable the bot/);
 assert.match(page,/Your paired DEMO terminals/);
 assert.match(page,/action:"REVOKE"|action:\\"REVOKE\\"/);
 assert.match(page,/window\.confirm\(/);
 assert.match(page,/refreshBindings\(\)/);
 assert.match(dashboard,/sb_publishable_EsWQFeqMpYC6ZVexRkCV7Q_qC1tvKJI/);
 assert.match(page,/sb_publishable_EsWQFeqMpYC6ZVexRkCV7Q_qC1tvKJI/);
 assert.equal((trade.match(/<button\b/g)||[]).length,2,"Trade DEMO page must retain only Start Bot and Stop Bot controls");
 assert.match(trade,/\/api\/mt5\/status/);
 assert.match(trade,/window\.setInterval\(refreshConnection,5000\)/);
});

test("pairing page never enables trading controls or treats pairing as execution approval",async()=>{
 const page=await readFile(new URL("../mt5-connect.html",import.meta.url),"utf8");
 assert.match(page,/does not place trades or enable the bot/);
 assert.match(page,/Start Bot remains locked/);
 assert.match(page,/orderSubmissionEnabled/);
 assert.match(page,/DEMO-only pairing/);
});
