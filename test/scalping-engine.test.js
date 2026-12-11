import test from "node:test";
import assert from "node:assert/strict";
import {analyseScalping, mergeCompletedM5, fibonacciBands, marketStructureContext, latestContiguousCandles, higherTimeframeTrendContext, liquiditySweepContinuation} from "../lib/scalping-engine.js";
const now=Date.now();
function candles({trend="up",count=60}={}){
 let price=2000;const rows=[];
 for(let i=0;i<count;i++){
  const open=price;price+=trend==="up"?0.12:trend==="down"?-0.12:0.01;
  rows.push({epoch:Math.floor(now/60000)*60-count*60+i*60,open,high:Math.max(open,price)+0.03,low:Math.min(open,price)-0.03,close:price});
 }
 return rows;
}
function tick(side="BUY",price=2008){
 return {source:"DERIV",instrument:"XAUUSD",providerSymbol:"frxXAUUSD",quote:price,bid:price-.05,ask:price+.05,quoteAsOf:new Date(now).toISOString(),receivedAt:new Date(now).toISOString()};
}
test("scalping engine accepts a paired-account MT5 DEMO Bid/Ask tick without Deriv fields",()=>{
 const t={source:"MT5",broker:"MT5",accountMode:"DEMO",
  accountRef:"550e8400-e29b-41d4-a716-446655440000",login:"12345678",
  server:"ExampleBroker-Demo",instrument:"XAUUSD",bid:2007.95,ask:2008.05,
  quoteAsOf:new Date(now).toISOString(),receivedAt:new Date(now).toISOString()};
 const result=analyseScalping({instrument:"XAUUSD",candles:candles(),tick:t,now});
 assert.notEqual(result.reason,"VERIFIED_TICK_REQUIRED");
});
test("scalping engine rejects MT5 REAL, unpaired and malformed account identity ticks",()=>{
 const base={source:"MT5",broker:"MT5",accountMode:"DEMO",
  accountRef:"550e8400-e29b-41d4-a716-446655440000",login:"12345678",
  server:"ExampleBroker-Demo",instrument:"XAUUSD",bid:2007.95,ask:2008.05,
  quoteAsOf:new Date(now).toISOString(),receivedAt:new Date(now).toISOString()};
 for(const patch of [
  {accountMode:"REAL"},
  {accountRef:"not-a-uuid"},
  {login:"0"},
  {server:"Bad\r\nHeader"},
  {broker:"OTHER"}
 ]) {
  const result=analyseScalping({instrument:"XAUUSD",candles:candles(),tick:{...base,...patch},now});
  assert.equal(result.reason,"VERIFIED_TICK_REQUIRED");
 }
});
test("scalping engine blocks stale ticks",()=>{
 const t=tick();t.receivedAt=new Date(now-5000).toISOString();
 assert.equal(analyseScalping({instrument:"XAUUSD",candles:candles(),tick:t,now}).reason,"TICK_STALE");
});
test("scalping engine requires verified bid and ask",()=>{
 const t=tick();delete t.bid;delete t.ask;
 assert.equal(analyseScalping({instrument:"XAUUSD",candles:candles(),tick:t,now}).reason,"VERIFIED_BID_ASK_REQUIRED");
});
test("scalping engine blocks mismatched instrument",()=>{
 assert.equal(analyseScalping({instrument:"EURUSD",candles:candles(),tick:tick(),now}).reason,"VERIFIED_TICK_REQUIRED");
});
test("scalping engine returns WAIT when no momentum breakout is confirmed",()=>{
 const c=candles();const t=tick("BUY",c.at(-1).close);
 const result=analyseScalping({instrument:"XAUUSD",candles:c,tick:t,now});
 assert.equal(result.direction,"WAIT");
});
test("scalping engine rejects malformed candle history",()=>{
 assert.throws(()=>analyseScalping({instrument:"XAUUSD",candles:[],tick:tick(),now}),/35 completed M1 candles/);
});

test("scalping engine confirms a BUY only on M1 breakout with aligned M5 trend",()=>{
 const rows=[];let price=2000;
 for(let i=0;i<60;i++){
  const open=price;price+=i===59?0.05:(i%2===0?0.05:-0.03);
  rows.push({epoch:Math.floor(now/1000)-((60-i)*60),open,high:Math.max(open,price)+0.01,low:Math.min(open,price)-0.01,close:price});
 }
 const last=rows.at(-1);
 const quote=last.high+0.02;
 const t={source:"DERIV",instrument:"XAUUSD",providerSymbol:"frxXAUUSD",quote,bid:quote-0.002,ask:quote+0.002,quoteAsOf:new Date(now).toISOString(),receivedAt:new Date(now).toISOString()};
 const trendBase=Math.floor((now/1000)/300)*300-300;
 const trend=Array.from({length:30},(_,i)=>{const close=1900+i*0.5;return {epoch:trendBase-(29-i)*300,open:close-0.2,high:close+0.5,low:close-0.5,close};});
 const contextRows=(interval,direction)=>Array.from({length:30},(_,i)=>{
  const close=direction==="BUY"?1900+i*0.5:1915-i*0.5,open=direction==="BUY"?close-0.2:close+0.2;
  return {epoch:Math.floor(now/1000/interval)*interval-interval-(29-i)*interval,open,high:Math.max(open,close)+0.5,low:Math.min(open,close)-0.5,close};
 });
 const contextCandles={M15:contextRows(900,"BUY"),H1:contextRows(3600,"BUY"),H4:contextRows(14400,"BUY")};
 const result=analyseScalping({instrument:"XAUUSD",candles:rows,trendCandles:trend,contextCandles,tick:t,now});
 assert.equal(result.direction,"BUY");
 assert.ok(result.stopLoss<result.entry);
 assert.ok(result.takeProfit>result.entry);
});

test("M5 merger reconstructs only complete contiguous five-minute candles",()=>{
 const base=Math.floor((now/1000)/300)*300;
 const m1=Array.from({length:10},(_,i)=>{
  const open=2000+i,close=open+0.5;
  return {epoch:base+i*60,open,high:close+0.2,low:open-0.2,close};
 });
 const result=mergeCompletedM5([],m1);
 assert.equal(result.length,2);
 assert.equal(result[0].epoch,base);
 assert.equal(result[0].open,2000);
 assert.equal(result[0].close,2004.5);
 assert.equal(result[1].epoch,base+300);
});
test("M5 merger rejects groups with a missing or duplicated M1 minute and preserves provider history",()=>{
 const base=Math.floor((now/1000)/300)*300;
 const provider=[{epoch:base-300,open:100,high:103,low:99,close:102}];
 const m1=Array.from({length:5},(_,i)=>({epoch:base+i*60,open:2000+i,high:2001+i,low:1999+i,close:2000.5+i})).filter((_,i)=>i!==2);
 m1.push({...m1[1]});
 const result=mergeCompletedM5(provider,m1);
 assert.deepEqual(result,[provider[0]]);
});

test("Fibonacci scalping bands use the completed M1 swing range",()=>{
 const rows=Array.from({length:60},(_,i)=>({epoch:1000+i*60,open:100+i,high:100+i,low:90+i,close:95+i}));
 const fib=fibonacciBands(rows);
 assert.equal(fib.swingHigh,159);
 assert.equal(fib.swingLow,90);
 assert.equal(fib.range,69);
 assert.ok(Math.abs(fib.retracement618-(159-69*0.618))<1e-9);
 assert.ok(Math.abs(fib.extension1272Up-(159+69*0.272))<1e-9);
 assert.ok(Math.abs(fib.extension1618Down-(90-69*0.618))<1e-9);
});
test("scalping WAIT diagnostics include Fibonacci retracement and extension bands",()=>{
 const c=candles();
 const t=tick("BUY",c.at(-1).close);
 const result=analyseScalping({instrument:"XAUUSD",candles:c,tick:t,now});
 assert.equal(result.direction,"WAIT");
 assert.ok(result.indicators.fibonacci);
 assert.ok(result.indicators.fibonacci.retracement618>result.indicators.fibonacci.swingLow);
});

test("scalping instrument normalization removes spaces, slashes and separators",()=>{
 const result=analyseScalping({instrument:"XAU USD",candles:candles(),tick:tick(),now});
 assert.notEqual(result.reason,"VERIFIED_TICK_REQUIRED");
});

test("market structure reports confirmed swing levels, BOS, CHOCH and order-block candidates",()=>{
 const highs=[10,11,12,11,10,9,10,11,12,11,10,9,10,11,15,14,13,14,16];
 const rows=highs.map((high,i)=>{
  const low=high-2,open=high-1,close=i===18?high-0.2:(i%2===0?high-0.4:high-1.4);
  return {epoch:1000+i*60,open,high,low,close};
 });
 const context=marketStructureContext(rows);
 assert.equal(context.latestSwingHigh,15);
 assert.equal(context.bosDirection,"BUY");
 assert.equal(context.support,11);
 assert.ok(context.orderBlockCandidate);
 assert.equal(context.orderBlockCandidate.side,"BUY");
});

test("scalping WAIT diagnostics expose price-action structure context",()=>{
 const c=candles(),t=tick("BUY",c.at(-1).close);
 const result=analyseScalping({instrument:"XAUUSD",candles:c,tick:t,now});
 assert.equal(result.direction,"WAIT");
 assert.ok(result.indicators.marketStructure);
 assert.ok(Object.hasOwn(result.indicators.marketStructure,"liquiditySweep"));
});

test("market structure identifies a bearish CHOCH after higher highs and higher lows",()=>{
 const highs=[10,11,12,11,10,11,12,11,10,12,13,12,11,13,14,13,12,11,10];
 const rows=highs.map((high,i)=>{
  const low=high-2,open=high-1;
  const close=i===17?10.5:i===18?8.5:(i%2===0?high-0.4:high-1.4);
  return {epoch:2000+i*60,open,high,low,close};
 });
 const context=marketStructureContext(rows);
 assert.equal(context.bosDirection,"SELL");
 assert.equal(context.chochDirection,"SELL");
});

test("market structure flags a bearish liquidity sweep above the latest swing high",()=>{
 const highs=[10,11,12,11,10,9,10,11,12,11,10,9,10,11,15,14,13,14,16];
 const rows=highs.map((high,i)=>{
  const low=high-2,open=high-1;
  const close=i===18?14.5:(i%2===0?high-0.4:high-1.4);
  return {epoch:3000+i*60,open,high,low,close};
 });
 const context=marketStructureContext(rows);
 assert.equal(context.latestSwingHigh,15);
 assert.equal(context.liquiditySweep,"SELL");
});

test("scalping engine rejects missing M1 minutes instead of calculating across a gap",()=>{
 const rows=candles();
 rows[30]={...rows[30],epoch:rows[30].epoch+60};
 assert.throws(()=>analyseScalping({instrument:"XAUUSD",candles:rows,tick:tick(),now}),/non-contiguous completed M1 candle history/);
});

test("latest contiguous candle suffix recovers after weekend or session gaps without bridging them",()=>{
 const base=1800000000;
 const rows=Array.from({length:80},(_,i)=>({epoch:base+i*60,open:100+i,high:102+i,low:99+i,close:101+i}));
 const afterGap=Array.from({length:40},(_,i)=>({epoch:base+100*60+i*60,open:300+i,high:302+i,low:299+i,close:301+i}));
 const result=latestContiguousCandles([...rows,...afterGap],60,240);
 assert.equal(result.length,40);
 assert.equal(result[0].epoch,afterGap[0].epoch);
 assert.equal(result.at(-1).epoch,afterGap.at(-1).epoch);
});
test("latest contiguous candle suffix resets on duplicate or malformed candles",()=>{
 const base=1800000000;
 const rows=Array.from({length:40},(_,i)=>({epoch:base+i*60,open:100+i,high:102+i,low:99+i,close:101+i}));
 const duplicate={...rows[20]};
 const suffix=latestContiguousCandles([...rows.slice(0,21),duplicate,...rows.slice(21)],60,240);
 assert.equal(suffix.length,20);
 const malformed=latestContiguousCandles([...rows.slice(0,20),{...rows[20],high:0},...rows.slice(21)],60,240);
 assert.equal(malformed.length,19);
});

test("scalping engine rejects M5 trend history with missing five-minute candles",()=>{
 const rows=candles(),base=Math.floor((now/1000)/300)*300;
 const trend=Array.from({length:30},(_,i)=>{const close=1900+i*0.5;return {epoch:base-(29-i)*300,open:close-0.2,high:close+0.5,low:close-0.5,close};});
 trend[17].epoch+=300;
 const t=tick();t.bid=t.quote-0.001;t.ask=t.quote+0.001;
 const result=analyseScalping({instrument:"XAUUSD",candles:rows,trendCandles:trend,tick:t,now});
 assert.equal(result.direction,"WAIT");
 assert.equal(result.reason,"TREND_CONFIRMATION_UNAVAILABLE");
});
test("scalping engine rejects malformed M5 trend candles",()=>{
 const rows=candles(),base=Math.floor((now/1000)/300)*300;
 const trend=Array.from({length:30},(_,i)=>{const close=1900+i*0.5;return {epoch:base-(29-i)*300,open:close-0.2,high:close+0.5,low:close-0.5,close};});
 trend[20].high=0;
 const t=tick();t.bid=t.quote-0.001;t.ask=t.quote+0.001;
 const result=analyseScalping({instrument:"XAUUSD",candles:rows,trendCandles:trend,tick:t,now});
 assert.equal(result.direction,"WAIT");
 assert.equal(result.reason,"TREND_CONFIRMATION_UNAVAILABLE");
});

test("higher timeframe context requires contiguous M15 H1 and H4 candles",()=>{
 const make=(interval,base,step)=>Array.from({length:30},(_,i)=>{const close=base+i*step;return {epoch:Math.floor(now/1000/interval)*interval-interval-(29-i)*interval,open:close-0.1,high:close+0.2,low:close-0.2,close};});
 const context=higherTimeframeTrendContext({M15:make(900,100,0.2),H1:make(3600,100,0.3),H4:make(14400,100,0.4)});
 assert.equal(context.M15.direction,"BUY");assert.equal(context.H1.direction,"BUY");assert.equal(context.H4.direction,"BUY");
 const broken=make(3600,100,0.3);broken[10].epoch+=3600;
 assert.equal(higherTimeframeTrendContext({M15:make(900,100,0.2),H1:broken,H4:make(14400,100,0.4)}),null);
});

test("scalping engine fails closed when M15 H1 or H4 context is missing",()=>{
 const t=tick();t.bid=t.quote-0.001;t.ask=t.quote+0.001;
 const result=analyseScalping({instrument:"XAUUSD",candles:candles(),trendCandles:undefined,contextCandles:{M15:[],H1:[],H4:[]},tick:t,now});
 assert.equal(result.direction,"WAIT");
 assert.equal(result.reason,"HIGHER_TIMEFRAME_CONTEXT_UNAVAILABLE");
});

test("higher timeframe context becomes unavailable when its latest completed candle is stale",()=>{
 const make=(interval)=>Array.from({length:30},(_,i)=>{const close=100+i;return {epoch:Math.floor(now/1000/interval)*interval-interval-(29-i)*interval,open:close-0.1,high:close+0.2,low:close-0.2,close};});
 const context={M15:make(900),H1:make(3600),H4:make(14400)};
 assert.ok(higherTimeframeTrendContext(context,now));
 assert.equal(higherTimeframeTrendContext(context,now+900*3000),null);
});

test("scalping engine waits when H4 context conflicts with a valid M1 and M5 BUY",()=>{
 const rows=[];let price=2000;
 for(let i=0;i<60;i++){
  const open=price;price+=i===59?0.05:(i%2===0?0.05:-0.03);
  rows.push({epoch:Math.floor(now/1000)-((60-i)*60),open,high:Math.max(open,price)+0.01,low:Math.min(open,price)-0.01,close:price});
 }
 const last=rows.at(-1),quote=last.high+0.02;
 const t={source:"DERIV",instrument:"XAUUSD",providerSymbol:"frxXAUUSD",quote,bid:quote-0.002,ask:quote+0.002,quoteAsOf:new Date(now).toISOString(),receivedAt:new Date(now).toISOString()};
 const trendBase=Math.floor((now/1000)/300)*300-300;
 const trend=Array.from({length:30},(_,i)=>{const close=1900+i*0.5;return {epoch:trendBase-(29-i)*300,open:close-0.2,high:close+0.5,low:close-0.5,close};});
 const contextRows=(interval,direction)=>Array.from({length:30},(_,i)=>{
  const close=direction==="BUY"?1900+i*0.5:1915-i*0.5,open=direction==="BUY"?close-0.2:close+0.2;
  return {epoch:Math.floor(now/1000/interval)*interval-interval-(29-i)*interval,open,high:Math.max(open,close)+0.5,low:Math.min(open,close)-0.5,close};
 });
 const result=analyseScalping({instrument:"XAUUSD",candles:rows,trendCandles:trend,contextCandles:{M15:contextRows(900,"BUY"),H1:contextRows(3600,"BUY"),H4:contextRows(14400,"SELL")},tick:t,now});
 assert.equal(result.direction,"WAIT");
 assert.equal(result.reason,"HIGHER_TIMEFRAME_TREND_CONFLICT");
});


test("liquidity-sweep continuation requires reclaim then a fresh directional quote break",()=>{
 const lastBuy={low:99,high:102,close:101};
 const buyStructure={liquiditySweep:"BUY",sweepReclaimed:true,sweptLevel:100};
 assert.equal(liquiditySweepContinuation({direction:"BUY",structure:buyStructure,last:lastBuy,tick:{bid:102.08,ask:102.10},spread:0.02}),true);
 assert.equal(liquiditySweepContinuation({direction:"BUY",structure:buyStructure,last:lastBuy,tick:{bid:102.00,ask:102.01},spread:0.02}),false);
 const lastSell={low:103,high:106,close:104};
 const sellStructure={liquiditySweep:"SELL",sweepReclaimed:true,sweptLevel:105};
 assert.equal(liquiditySweepContinuation({direction:"SELL",structure:sellStructure,last:lastSell,tick:{bid:102.90,ask:102.92},spread:0.02}),true);
 assert.equal(liquiditySweepContinuation({direction:"SELL",structure:sellStructure,last:lastSell,tick:{bid:103.00,ask:103.02},spread:0.02}),false);
});

test("liquidity-sweep continuation rejects unreclaimed, opposite-side and malformed evidence",()=>{
 const last={low:99,high:102,close:101};
 const tick={bid:102.08,ask:102.10};
 assert.equal(liquiditySweepContinuation({direction:"BUY",structure:{liquiditySweep:"SELL",sweepReclaimed:true,sweptLevel:100},last,tick,spread:0.02}),false);
 assert.equal(liquiditySweepContinuation({direction:"BUY",structure:{liquiditySweep:"BUY",sweepReclaimed:false,sweptLevel:100},last,tick,spread:0.02}),false);
 assert.equal(liquiditySweepContinuation({direction:"BUY",structure:{liquiditySweep:"BUY",sweepReclaimed:true,sweptLevel:100},last:{...last,close:99.5},tick,spread:0.02}),false);
 assert.equal(liquiditySweepContinuation({direction:"BUY",structure:{liquiditySweep:"BUY",sweepReclaimed:true,sweptLevel:100},last,tick:{bid:102.08,ask:102.10},spread:-1}),false);
});

test("strict scalping entry mode waits for sweep-reclaim continuation instead of breakout alone",()=>{
 const rows=[];let price=2000;
 for(let i=0;i<60;i++){
  const open=price;price+=i===59?0.05:(i%2===0?0.05:-0.03);
  rows.push({epoch:Math.floor(now/1000)-((60-i)*60),open,high:Math.max(open,price)+0.01,low:Math.min(open,price)-0.01,close:price});
 }
 const last=rows.at(-1),quote=last.high+0.02;
 const t={source:"DERIV",instrument:"XAUUSD",providerSymbol:"frxXAUUSD",quote,bid:quote-0.002,ask:quote+0.002,quoteAsOf:new Date(now).toISOString(),receivedAt:new Date(now).toISOString()};
 const result=analyseScalping({instrument:"XAUUSD",candles:rows,tick:t,now,config:{requireLiquiditySweepContinuation:true}});
 assert.equal(result.direction,"WAIT");
 assert.equal(result.reason,"LIQUIDITY_SWEEP_CONTINUATION_NOT_CONFIRMED");
});

test("strict engine emits BUY only after a real completed bullish sweep reclaim and live Ask continuation",()=>{
 const base=Math.floor(now/60000)*60-60*60;
 const deltas=[0.18,-0.12,0.15,-0.10,0.20,-0.13,0.16,-0.11];
 let price=2000;
 const rows=Array.from({length:60},(_,i)=>{
  const open=price,close=open+deltas[i%deltas.length];
  price=close;
  return {epoch:base+i*60,open,high:Math.max(open,close)+0.12,low:Math.min(open,close)-0.12,close};
 });
 rows[56].low=rows[56].open-1;
 rows[59].low=rows[56].low-0.05;
 rows[59].close=rows[59].open+0.18;
 rows[59].high=rows[59].close+0.12;
 const last=rows.at(-1),ask=last.high+0.03;
 const tick={source:"DERIV",instrument:"XAUUSD",providerSymbol:"frxXAUUSD",quote:ask-0.005,
  bid:ask-0.01,ask,quoteAsOf:new Date(now).toISOString(),receivedAt:new Date(now).toISOString()};
 const m5Base=Math.floor(now/1000/300)*300-30*300;
 const trend=Array.from({length:30},(_,i)=>{
  const close=1900+i*0.5;
  return {epoch:m5Base+i*300,open:close-0.2,high:close+0.5,low:close-0.5,close};
 });
 const makeHigher=(interval)=>Array.from({length:30},(_,i)=>{
  const close=1900+i*0.5;
  return {epoch:Math.floor(now/1000/interval)*interval-interval-(29-i)*interval,
   open:close-0.2,high:close+0.5,low:close-0.5,close};
 });
 const result=analyseScalping({instrument:"XAUUSD",candles:rows,trendCandles:trend,
  contextCandles:{M15:makeHigher(900),H1:makeHigher(3600),H4:makeHigher(14400)},
  tick,now,config:{requireLiquiditySweepContinuation:true}});
 assert.equal(result.direction,"BUY");
 assert.equal(result.indicators.marketStructure.liquiditySweep,"BUY");
 assert.equal(result.indicators.marketStructure.sweepReclaimed,true);
});

test("scalping engine rejects stale or still-forming M1 candles",()=>{
 const stale=candles().map(c=>({...c,epoch:c.epoch-300}));
 assert.throws(()=>analyseScalping({instrument:"XAUUSD",candles:stale,tick:tick(),now}),/incomplete or stale/);
 const forming=candles().map(c=>({...c}));
 forming[forming.length-1]={...forming.at(-1),epoch:forming.at(-1).epoch+60};
 assert.throws(()=>analyseScalping({instrument:"XAUUSD",candles:forming,tick:tick(),now}));
});

test("higher-timeframe MT5 context accepts broker-anchored H4 bars while enforcing contiguous intervals",()=>{
 const nowSec=Math.floor(now/1000);
 const make=(interval,offset=0)=>{
  const latest=Math.floor((nowSec-offset)/interval)*interval+offset-interval;
  return Array.from({length:25},(_,i)=>{
   const close=1900+i*0.5;
   return {epoch:latest-(24-i)*interval,open:close-0.2,high:close+0.5,low:close-0.5,close};
  });
 };
 const context={
  M15:make(900),
  H1:make(3600),
  H4:make(14400,7200)
 };
 assert.equal(context.H4.at(-1).epoch%14400,7200);
 assert.ok(higherTimeframeTrendContext(context,now));
 context.H4[12]={...context.H4[12],epoch:context.H4[12].epoch+14400};
 assert.equal(higherTimeframeTrendContext(context,now),null);
});

test("higher-timeframe context tolerates a bounded Friday-to-Sunday market closure but rejects weekday data gaps",()=>{
 const testNow=Date.parse("2026-12-08T20:00:00.000Z");
 const make=(interval)=>{
  const latest=Math.floor(testNow/1000/interval)*interval-interval;
  return Array.from({length:25},(_,i)=>{
   const close=1900+i*0.5;
   return {epoch:latest-(24-i)*interval,open:close-0.2,high:close+0.5,low:close-0.5,close};
  });
 };
 const close=1900;
 const h4=[];
 const friday=Date.parse("2026-12-04T20:00:00.000Z")/1000;
 const sunday=Date.parse("2026-12-06T20:00:00.000Z")/1000;
 for(let i=0;i<13;i++){
  const value=close+i*0.5;
  h4.push({epoch:friday-(12-i)*14400,open:value-0.2,high:value+0.5,low:value-0.5,close:value});
 }
 for(let i=0;i<12;i++){
  const value=close+(13+i)*0.5;
  h4.push({epoch:sunday+i*14400,open:value-0.2,high:value+0.5,low:value-0.5,close:value});
 }
 const context={M15:make(900),H1:make(3600),H4:h4};
 assert.equal(h4[13].epoch-h4[12].epoch,48*3600);
 assert.ok(higherTimeframeTrendContext(context,testNow));
 const broken={...context,H1:context.H1.map(c=>({...c}))};
 broken.H1[12].epoch+=3600;
 assert.equal(higherTimeframeTrendContext(broken,testNow),null);
});
