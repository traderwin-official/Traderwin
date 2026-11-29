import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

test("scalping worker keeps Deriv public WebSocket alive and detects silent disconnects",async()=>{
 const worker=await readFile(new URL("../services/scalping-worker/index.js",import.meta.url),"utf8");
 assert.match(worker,/ping:1,req_id/);
 assert.match(worker,/pingTimer=setInterval[\s\S]*?30000/);
 assert.match(worker,/pingWatchdogTimer=setInterval[\s\S]*?5000/);
 assert.match(worker,/Date\.now\(\)-pendingPingAt<=15000/);
 assert.match(worker,/msg\.msg_type==="ping"/);
 assert.match(worker,/state\.pingRttMs/);
});

test("scalping worker reconnects with capped exponential backoff and jitter",async()=>{
 const worker=await readFile(new URL("../services/scalping-worker/index.js",import.meta.url),"utf8");
 assert.match(worker,/retry\*\(0\.8\+Math\.random\(\)\*0\.4\)/);
 assert.match(worker,/Math\.min\(retry\*2,30000\)/);
});

test("scalping worker clears keepalive and watchdog timers on socket close",async()=>{
 const worker=await readFile(new URL("../services/scalping-worker/index.js",import.meta.url),"utf8");
 const close=worker.slice(worker.indexOf("function closeSocket()"),worker.indexOf("async function subscribeSet"));
 assert.match(close,/clearInterval\(pingTimer\)/);
 assert.match(close,/clearInterval\(pingWatchdogTimer\)/);
});
