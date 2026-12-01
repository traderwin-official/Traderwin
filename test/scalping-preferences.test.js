import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

test("retired website-paper preference endpoint fails closed without touching Supabase",async()=>{
 const s=await readFile(new URL("../handlers/bots/demo/scalping-preferences.js",import.meta.url),"utf8");
 assert.match(s,/status\(410\)/);
 assert.match(s,/WEBSITE_DEMO_PAPER_RETIRED/);
 assert.match(s,/BROKER_CONNECTED_DEMO_ONLY/);
 assert.doesNotMatch(s,/createClient|SUPABASE_SERVICE_ROLE_KEY|\.from\(/);
});
