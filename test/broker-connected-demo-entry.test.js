import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

test("website DEMO and broker-connected DEMO remain separate entry points",async()=>{
 const index=await readFile(new URL("../index.html",import.meta.url),"utf8");
 const demo=await readFile(new URL("../demo.html",import.meta.url),"utf8");
 assert.match(index,/href="#demoSimulator"/);
 assert.match(index,/<strong>Trade DEMO<\/strong>/);
 assert.match(index,/href="\/demo-sandbox\.html"/);
 assert.match(index,/href="\/demo\.html"/);
 assert.match(index,/MT5 DEMO Connection/);
 assert.match(index,/href="#demoScalpingPanel"/);
 assert.doesNotMatch(index,/#bots\{display:none!important\}/);
 assert.match(index,/id="demoSimulator"/);
 assert.match(index,/id="demoScalpingPanel"/);
 assert.match(demo,/Broker-connected demo terminal/);
 assert.match(demo,/MT5 terminal not connected/);
 assert.match(demo,/complete secure DEMO pairing/);
 assert.match(demo,/href="\/mt5-connect\.html"/);
 assert.match(demo,/Pairing verifies identity; it does not activate trading/);
 assert.match(demo,/id="startBot" disabled/);
 assert.match(demo,/id="stopBot" class="secondary" disabled/);
 assert.equal((demo.match(/<button\\b/g)||[]).length,2,"broker DEMO page exposes only Start Bot and Stop Bot");
 assert.match(demo,/Maximum 15 concurrent positions/);
});

test("website DEMO remains available while broker DEMO is separately gated",async()=>{
 const index=await readFile(new URL("../index.html",import.meta.url),"utf8");
 const sandbox=await readFile(new URL("../demo-sandbox.html",import.meta.url),"utf8");
 assert.match(index,/Trade DEMO/);
 assert.match(index,/virtual trading terminal/);
 assert.match(sandbox,/Offline DEMO Sandbox/);
 assert.match(sandbox,/This page runs entirely in your browser/);
 assert.doesNotMatch(sandbox,/window\\.location\\.replace\\("\\/demo\\.html"\\)/);
});

test("REAL order execution remains explicitly locked on broker DEMO page",async()=>{
 const demo=await readFile(new URL("../demo.html",import.meta.url),"utf8");
 assert.match(demo,/REAL/);
 assert.match(demo,/remains locked/);
});
