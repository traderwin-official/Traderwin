import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../demo-sandbox.html", import.meta.url), "utf8");

test("retired browser-only sandbox redirects to broker-connected DEMO", () => {
  assert.match(html, /DEMO has moved/);
  assert.match(html, /old browser-only virtual practice account has been retired/);
  assert.match(html, /http-equiv="refresh" content="0;url=\/demo\.html"/);
  assert.match(html, /window\.location\.replace\("\/demo\.html"\)/);
  assert.match(html, /href="\/demo\.html"/);
});

test("retired sandbox contains no virtual trading ticket or local position ledger", () => {
  for (const forbidden of [
    /id="balance"/, /id="equity"/, /id="symbol"/, /id="entry"/,
    /Open virtual position/i, /positions\.push/, /initialBalance/,
    /id="emergency"/, /id="reset"/
  ]) assert.doesNotMatch(html, forbidden);
});
