import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

test("MT5 status endpoint is registered in the single Vercel API router",async()=>{
 const source=await readFile(new URL("../api/router.js",import.meta.url),"utf8");
 assert.match(source,/import h38 from "\.\.\/handlers\/mt5\/status\.js"/);
 assert.match(source,/"\/api\/mt5\/status": h38/);
});
