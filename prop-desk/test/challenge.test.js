import test from "node:test";
import assert from "node:assert/strict";
import {challengeStatus} from "../lib/challenge.js";
test("challenge ready only when target and minimum days are met",()=>{
 const r=challengeStatus({progress:8,target:8,daysDone:5,minDays:5});
 assert.equal(r.ready,true);assert.equal(r.targetRemainingPct,0);assert.equal(r.tradingDaysRemaining,0);
});
test("reports remaining target and trading days",()=>{
 const r=challengeStatus({progress:3,target:8,daysDone:2,minDays:5});
 assert.equal(r.ready,false);assert.equal(r.targetRemainingPct,5);assert.equal(r.tradingDaysRemaining,3);
});
test("fails closed on missing or invalid challenge requirements",()=>{
 assert.equal(challengeStatus({progress:5,target:0,daysDone:1,minDays:5}).valid,false);
});
