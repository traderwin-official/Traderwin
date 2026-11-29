import test from "node:test";
import assert from "node:assert/strict";
import {claimScalpingEntryAttempt,completeScalpingEntryAttempt} from "../lib/scalping-entry-attempts.js";

test("one accepted scalping batch is attempted only once per candle and direction",()=>{
 const attempts=new Map(),args={sessionId:"s1",instrument:"XAUUSD",candleEpoch:1800000000,direction:"BUY",attempts,now:10000};
 assert.equal(claimScalpingEntryAttempt(args),true);
 assert.equal(completeScalpingEntryAttempt({sessionId:"s1",attempts,completed:true}),true);
 assert.equal(claimScalpingEntryAttempt({...args,now:20000}),false);
 assert.equal(claimScalpingEntryAttempt({...args,candleEpoch:1800000060,now:20000}),true);
});

test("an ambiguous attempt can retry after cooldown while retaining the same idempotency key",()=>{
 const attempts=new Map(),args={sessionId:"s1",instrument:"XAUUSD",candleEpoch:1800000000,direction:"SELL",attempts,now:10000};
 assert.equal(claimScalpingEntryAttempt(args),true);
 const first=attempts.get("s1").key;
 assert.equal(claimScalpingEntryAttempt({...args,now:12000}),false);
 assert.equal(claimScalpingEntryAttempt({...args,now:15000}),true);
 assert.equal(attempts.get("s1").key,first);
});

test("different sessions have independent entry-attempt locks",()=>{
 const attempts=new Map(),base={instrument:"XAUUSD",candleEpoch:1800000000,direction:"BUY",attempts,now:10000};
 assert.equal(claimScalpingEntryAttempt({...base,sessionId:"s1"}),true);
 assert.equal(claimScalpingEntryAttempt({...base,sessionId:"s2"}),true);
});
