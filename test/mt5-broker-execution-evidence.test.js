import test from "node:test";
import assert from "node:assert/strict";
import { verifyMt5BrokerExecutionEvidence } from "../lib/mt5-broker-execution-evidence.js";

const nowMs = Date.parse("2026-12-03T08:00:00.000Z");
const botMagicNumber = 62026001;
const marketIntent = { symbol: "XAUUSD.a", direction: "BUY", requestedVolume: 0.02, expectedPrice: 2350.2, stopLoss: 2345, takeProfit: 2360 };
const base = {
  accountRef: "12345678-1234-4234-8234-123456789012",
  accountMode: "DEMO",
  timestamp: new Date(nowMs).toISOString(),
  positions: [{
    ticket: "8001", positionIdentifier: "8001", symbol: "XAUUSD.a",
    direction: "BUY", entryPrice: 2350.2, volume: 0.02,
    magic: botMagicNumber, stopLoss: 2345, takeProfit: 2360
  }],
  symbols: [{ symbol: "XAUUSD.a", point: 0.01, bid: 2350.1, ask: 2350.2, quoteTimeMsc: nowMs, tradeAllowed: true }],
  recentDeals: []
};

test("market fill is accepted only when exact broker deals match order, volume and VWAP", () => {
  const snapshot = {
    ...base,
    recentDeals: [
      { ticket: "501", orderTicket: "9001", positionId: "8001", entryType: 0, dealType: 0, symbol: "XAUUSD.a", magic: botMagicNumber, volume: 0.01, price: 2350.1 },
      { ticket: "502", orderTicket: "9001", positionId: "8001", entryType: 0, dealType: 0, symbol: "XAUUSD.a", magic: botMagicNumber, volume: 0.01, price: 2350.3 }
    ]
  };
  assert.equal(verifyMt5BrokerExecutionEvidence({
    accountRef: base.accountRef, commandType: "PLACE_MARKET_ORDER", intent: marketIntent, snapshot, botMagicNumber, nowMs,
    evidence: {
      terminalStatus: "CONFIRMED", brokerConfirmed: true, brokerOrderId: "9001", symbol: "XAUUSD.a", direction: "BUY",
      brokerDealTickets: ["501", "502"], filledVolume: 0.02, averageFillPrice: 2350.2
    }
  }), true);
});

test("market APPLIED requires the exact live position protections and a fresh tradeable quote within 20 points", () => {
  const snapshot = {
    ...base,
    recentDeals: [{
      ticket: "501", orderTicket: "9001", positionId: "8001",
      entryType: 0, dealType: 0, symbol: "XAUUSD.a",
      magic: botMagicNumber, volume: 0.02, price: 2350.2
    }]
  };
  const evidence = {
    terminalStatus: "CONFIRMED", brokerConfirmed: true,
    brokerOrderId: "9001", symbol: "XAUUSD.a", direction: "BUY",
    brokerDealTickets: ["501"], filledVolume: 0.02, averageFillPrice: 2350.2
  };
  for (const changed of [
    { positions: [{ ...base.positions[0], stopLoss: 2344 }] },
    { positions: [{ ...base.positions[0], takeProfit: 2361 }] },
    { positions: [base.positions[0], { ...base.positions[0], ticket: "8002" }] },
    { symbols: [{ ...base.symbols[0], tradeAllowed: false }] },
    { symbols: [{ ...base.symbols[0], quoteTimeMsc: nowMs - 3001 }] },
    { symbols: [{ ...base.symbols[0], ask: 2350.0 }] }
  ]) {
    assert.throws(() => verifyMt5BrokerExecutionEvidence({
      accountRef: base.accountRef, commandType: "PLACE_MARKET_ORDER",
      intent: marketIntent, snapshot: { ...snapshot, ...changed },
      botMagicNumber, nowMs, evidence
    }));
  }
});

test("market fill rejects unrelated, duplicate, incomplete or mismatched broker deals", () => {
  const snapshot = {
    ...base,
    recentDeals: [
      { ticket: "501", orderTicket: "9001", positionId: "8001", entryType: 0, dealType: 0, symbol: "XAUUSD.a", magic: botMagicNumber, volume: 0.02, price: 2350.2 }
    ]
  };
  const valid = {
    terminalStatus: "CONFIRMED", brokerConfirmed: true, brokerOrderId: "9001", symbol: "XAUUSD.a", direction: "BUY",
    brokerDealTickets: ["501"], filledVolume: 0.02, averageFillPrice: 2350.2
  };
  for (const evidence of [
    { ...valid, brokerDealTickets: ["502"] },
    { ...valid, brokerDealTickets: ["501", "501"] },
    { ...valid, filledVolume: 0.03 },
    { ...valid, averageFillPrice: 2351 },
    { ...valid, brokerConfirmed: false }
  ]) {
    assert.throws(() => verifyMt5BrokerExecutionEvidence({
      accountRef: base.accountRef, commandType: "PLACE_MARKET_ORDER", intent: marketIntent, snapshot, botMagicNumber, nowMs, evidence
    }));
  }
});

test("protection modification must match the current broker position SL and unchanged TP", () => {
  const snapshot = {
    ...base,
    positions: [{ ticket: "8001", positionIdentifier: "8101", direction: "BUY", entryPrice: 2350, volume: 0.02, magic: botMagicNumber, stopLoss: 2360, takeProfit: 2370 }]
  };
  const evidence = {
    terminalStatus: "CONFIRMED", brokerConfirmed: true,
    positionTicket: "8001", positionIdentifier: "8101", direction: "BUY", entryPrice: 2350,
    confirmedStopLoss: 2360, confirmedTakeProfit: 2370
  };
  assert.equal(verifyMt5BrokerExecutionEvidence({
    accountRef: base.accountRef, commandType: "MODIFY_PROTECTION", snapshot, botMagicNumber, nowMs, evidence
  }), true);
  assert.throws(() => verifyMt5BrokerExecutionEvidence({
    accountRef: base.accountRef, commandType: "MODIFY_PROTECTION", snapshot, botMagicNumber, nowMs,
    evidence: { ...evidence, confirmedTakeProfit: 2371 }
  }));
});

test("protection acknowledgement rejects duplicate broker position identifiers", () => {
  const position = {
    ticket: "8001", positionIdentifier: "8101", direction: "BUY",
    entryPrice: 2350, volume: 0.02, magic: botMagicNumber,
    stopLoss: 2360, takeProfit: 2370
  };
  const snapshot = { ...base, positions: [position, { ...position, ticket: "8002" }] };
  assert.throws(() => verifyMt5BrokerExecutionEvidence({
    accountRef: base.accountRef, commandType: "MODIFY_PROTECTION",
    snapshot, botMagicNumber, nowMs,
    evidence: {
      terminalStatus: "CONFIRMED", brokerConfirmed: true,
      positionTicket: "8001", positionIdentifier: "8101",
      direction: "BUY", entryPrice: 2350,
      confirmedStopLoss: 2360, confirmedTakeProfit: 2370
    }
  }), /identity or SL\/TP/);
});

test("protection acknowledgement rejects stale position identity and stops outside the entry-to-target corridor", () => {
  const position = {
    ticket: "8001", positionIdentifier: "8101", direction: "BUY",
    entryPrice: 2350, volume: 0.02, magic: botMagicNumber,
    stopLoss: 2360, takeProfit: 2370
  };
  const snapshot = { ...base, positions: [position] };
  const evidence = {
    terminalStatus: "CONFIRMED", brokerConfirmed: true,
    positionTicket: "8001", positionIdentifier: "8101",
    direction: "BUY", entryPrice: 2350,
    confirmedStopLoss: 2360, confirmedTakeProfit: 2370
  };
  for (const patch of [
    { positionIdentifier: "8199" },
    { direction: "SELL" },
    { entryPrice: 2351 },
    { confirmedStopLoss: 2349 },
    { confirmedStopLoss: 2370 },
    { confirmedStopLoss: 2371 }
  ]) {
    assert.throws(() => verifyMt5BrokerExecutionEvidence({
      accountRef: base.accountRef, commandType: "MODIFY_PROTECTION",
      snapshot, botMagicNumber, nowMs, evidence: { ...evidence, ...patch }
    }));
  }
  const sellPosition = {
    ...position, direction: "SELL", entryPrice: 2370,
    stopLoss: 2360, takeProfit: 2350
  };
  assert.equal(verifyMt5BrokerExecutionEvidence({
    accountRef: base.accountRef, commandType: "MODIFY_PROTECTION",
    snapshot: { ...base, positions: [sellPosition] }, botMagicNumber, nowMs,
    evidence: {
      ...evidence, direction: "SELL", entryPrice: 2370,
      confirmedStopLoss: 2360, confirmedTakeProfit: 2350
    }
  }), true);
});

test("position close must match exact exit deals and remaining broker position volume", () => {
  const snapshot = {
    ...base,
    positions: [{ ticket: "8001", positionIdentifier: "8101", symbol: "XAUUSD.a", direction: "BUY", volume: 0.01, magic: botMagicNumber, stopLoss: 2345, takeProfit: 2370 }],
    recentDeals: [
      { ticket: "601", orderTicket: "9101", positionId: "8101", symbol: "XAUUSD.a", dealType: 1, entryType: 1, magic: botMagicNumber, volume: 0.01, price: 2340 }
    ]
  };
  const evidence = {
    terminalStatus: "CONFIRMED", brokerConfirmed: true, positionTicket: "8001", positionIdentifier: "8101",
    brokerDealTickets: ["601"], brokerOrderId: "9101", symbol: "XAUUSD.a", direction: "BUY", closedVolume: 0.01, remainingVolume: 0.01
  };
  assert.equal(verifyMt5BrokerExecutionEvidence({
    accountRef: base.accountRef, commandType: "CLOSE_POSITION", snapshot, botMagicNumber, nowMs, evidence
  }), true);
  assert.throws(() => verifyMt5BrokerExecutionEvidence({
    accountRef: base.accountRef, commandType: "CLOSE_POSITION", snapshot, botMagicNumber, nowMs,
    evidence: { ...evidence, remainingVolume: 0 }
  }));
  assert.throws(() => verifyMt5BrokerExecutionEvidence({
    accountRef: base.accountRef, commandType: "CLOSE_POSITION", snapshot, botMagicNumber, nowMs,
    evidence: { ...evidence, positionIdentifier: "8001" }
  }), /exit deals/);
});

test("broker execution verification fails closed for stale, future, wrong-account and non-DEMO snapshots", () => {
  const evidence = {
    terminalStatus: "CONFIRMED", brokerConfirmed: true, positionTicket: "8001", positionIdentifier: "8101", direction: "BUY", entryPrice: 2350,
    confirmedStopLoss: 2360, confirmedTakeProfit: 2370
  };
  const snapshots = [
    { ...base, timestamp: new Date(nowMs - 5001).toISOString() },
    { ...base, timestamp: new Date(nowMs + 1).toISOString() },
    { ...base, accountRef: "87654321-1234-4234-8234-123456789012" },
    { ...base, accountMode: "REAL" }
  ];
  for (const snapshot of snapshots) {
    assert.throws(() => verifyMt5BrokerExecutionEvidence({
      accountRef: base.accountRef, commandType: "MODIFY_PROTECTION", botMagicNumber,
      snapshot: { ...snapshot, positions: [{ ticket: "8001", positionIdentifier: "8101", direction: "BUY", entryPrice: 2350, magic: botMagicNumber, stopLoss: 2360, takeProfit: 2370 }] },
      nowMs, evidence
    }));
  }
});

test("manual positions and deals cannot satisfy bot execution evidence", () => {
  const manualDealSnapshot = {
    ...base,
    recentDeals: [{
      ticket: "701", orderTicket: "9001", positionId: "8001",
      entryType: 0, dealType: 0, symbol: "XAUUSD.a", magic: botMagicNumber + 1, volume: 0.02, price: 2350.2
    }]
  };
  assert.throws(() => verifyMt5BrokerExecutionEvidence({
    accountRef: base.accountRef, commandType: "PLACE_MARKET_ORDER", intent: marketIntent,
    snapshot: manualDealSnapshot, botMagicNumber, nowMs,
    evidence: {
      terminalStatus: "CONFIRMED", brokerConfirmed: true, brokerOrderId: "9001", symbol: "XAUUSD.a", direction: "BUY",
      brokerDealTickets: ["701"], filledVolume: 0.02, averageFillPrice: 2350.2
    }
  }));
  const manualPositionSnapshot = {
    ...base,
    positions: [{ ticket: "8001", positionIdentifier: "8101", direction: "BUY", entryPrice: 2350, magic: botMagicNumber + 1, stopLoss: 2360, takeProfit: 2370 }]
  };
  assert.throws(() => verifyMt5BrokerExecutionEvidence({
    accountRef: base.accountRef, commandType: "MODIFY_PROTECTION",
    snapshot: manualPositionSnapshot, botMagicNumber, nowMs,
    evidence: {
      terminalStatus: "CONFIRMED", brokerConfirmed: true,
      positionTicket: "8001", positionIdentifier: "8101", direction: "BUY", entryPrice: 2350,
      confirmedStopLoss: 2360, confirmedTakeProfit: 2370
    }
  }));
});

test("partial close cannot reconcile against a different or manual remaining position",()=> {
  const evidence = {
    terminalStatus:"CONFIRMED", brokerConfirmed:true, positionTicket:"8001", positionIdentifier:"8101",
    brokerDealTickets:["601"], brokerOrderId:"9101", symbol:"XAUUSD.a", direction:"BUY", closedVolume:0.01, remainingVolume:0.01
  };
  const deal = {ticket:"601",orderTicket:"9101",positionId:"8101",symbol:"XAUUSD.a",dealType:1,entryType:1,magic:botMagicNumber,volume:0.01,price:2340};
  for (const position of [
    {ticket:"8001",positionIdentifier:"9999",symbol:"XAUUSD.a",direction:"BUY",volume:0.01,magic:botMagicNumber},
    {ticket:"8001",positionIdentifier:"8101",symbol:"XAUUSD.a",direction:"BUY",volume:0.01,magic:botMagicNumber+1},
    {ticket:"8001",positionIdentifier:"8101",symbol:"XAUUSD.a",direction:"BUY",volume:0,magic:botMagicNumber}
  ]) {
    assert.throws(()=>verifyMt5BrokerExecutionEvidence({
      accountRef:base.accountRef,commandType:"CLOSE_POSITION",snapshot:{...base,positions:[position],recentDeals:[deal]},
      botMagicNumber,nowMs,evidence
    }),/identity or ownership/);
  }
});

test("partial close rejects ambiguous duplicate remaining broker position tickets",()=> {
  const position = {ticket:"8001",positionIdentifier:"8101",symbol:"XAUUSD.a",direction:"BUY",volume:0.01,magic:botMagicNumber};
  const snapshot = {...base,positions:[position,{...position}],recentDeals:[
    {ticket:"601",orderTicket:"9101",positionId:"8101",symbol:"XAUUSD.a",dealType:1,entryType:1,magic:botMagicNumber,volume:0.01,price:2340}
  ]};
  assert.throws(()=>verifyMt5BrokerExecutionEvidence({
    accountRef:base.accountRef,commandType:"CLOSE_POSITION",snapshot,botMagicNumber,nowMs,
    evidence:{terminalStatus:"CONFIRMED",brokerConfirmed:true,positionTicket:"8001",positionIdentifier:"8101",
      brokerDealTickets:["601"],brokerOrderId:"9101",symbol:"XAUUSD.a",direction:"BUY",closedVolume:0.01,remainingVolume:0.01}
  }),/identity or ownership/);
});

test("broker execution evidence rejects duplicate deal identifiers in a snapshot",()=> {
  const deal = {ticket:"501",orderTicket:"9001",positionId:"8001",entryType:0,magic:botMagicNumber,volume:0.02,price:2350.2};
  const snapshot = {...base,recentDeals:[deal,{...deal,price:2350.3}]};
  assert.throws(()=>verifyMt5BrokerExecutionEvidence({
    accountRef:base.accountRef,commandType:"PLACE_MARKET_ORDER",intent:marketIntent,snapshot,botMagicNumber,nowMs,
    evidence:{terminalStatus:"CONFIRMED",brokerConfirmed:true,brokerOrderId:"9001",symbol:"XAUUSD.a",direction:"BUY",
      brokerDealTickets:["501"],filledVolume:0.02,averageFillPrice:2350.2}
  }),/fill deals/);
});


test("market fill evidence is bound to immutable symbol, side and requested volume", () => {
  const snapshot = {
    ...base,
    positions: [{
      ticket: "8002", positionIdentifier: "8002", symbol: "XAUUSD.a",
      direction: "BUY", entryPrice: 2350.2, volume: 0.01,
      magic: botMagicNumber, stopLoss: 2345, takeProfit: 2360
    }],
    recentDeals: [{
      ticket: "503", orderTicket: "9002", positionId: "8002",
      symbol: "XAUUSD.a", dealType: 0, entryType: 0,
      magic: botMagicNumber, volume: 0.01, price: 2350.2
    }]
  };
  const validEvidence = {
    terminalStatus: "CONFIRMED", brokerConfirmed: true,
    brokerOrderId: "9002", symbol: "XAUUSD.a", direction: "BUY",
    brokerDealTickets: ["503"], filledVolume: 0.01, averageFillPrice: 2350.2
  };
  assert.equal(verifyMt5BrokerExecutionEvidence({
    accountRef: base.accountRef, commandType: "PLACE_MARKET_ORDER",
    intent: marketIntent, snapshot, botMagicNumber, nowMs, evidence: validEvidence
  }), true);

  for (const patch of [
    { symbol: "EURUSD" },
    { direction: "SELL" },
    { filledVolume: 0.03 }
  ]) {
    assert.throws(() => verifyMt5BrokerExecutionEvidence({
      accountRef: base.accountRef, commandType: "PLACE_MARKET_ORDER",
      intent: marketIntent, snapshot, botMagicNumber, nowMs,
      evidence: { ...validEvidence, ...patch }
    }));
  }
  for (const intent of [
    { ...marketIntent, symbol: "" },
    { ...marketIntent, direction: "SIDEWAYS" },
    { ...marketIntent, requestedVolume: 0 },
    { ...marketIntent, stopLoss: 2365, takeProfit: 2360 }
  ]) {
    assert.throws(() => verifyMt5BrokerExecutionEvidence({
      accountRef: base.accountRef, commandType: "PLACE_MARKET_ORDER",
      intent, snapshot, botMagicNumber, nowMs, evidence: validEvidence
    }));
  }
  const wrongBrokerSide = {
    ...snapshot,
    recentDeals: snapshot.recentDeals.map(deal => ({ ...deal, dealType: 1 }))
  };
  assert.throws(() => verifyMt5BrokerExecutionEvidence({
    accountRef: base.accountRef, commandType: "PLACE_MARKET_ORDER",
    intent: marketIntent, snapshot: wrongBrokerSide, botMagicNumber, nowMs,
    evidence: validEvidence
  }), /symbol, side, ownership/);
});

test("market entry evidence rejects MT5 reversal deals masquerading as new fills",()=>{
 const snapshot={...base,recentDeals:[{
  ticket:"503",orderTicket:"9001",positionId:"8001",entryType:2,dealType:0,
  symbol:"XAUUSD.a",magic:botMagicNumber,volume:0.02,price:2350.2
 }]};
 assert.throws(()=>verifyMt5BrokerExecutionEvidence({
  accountRef:base.accountRef,commandType:"PLACE_MARKET_ORDER",intent:marketIntent,
  snapshot,botMagicNumber,nowMs,
  evidence:{terminalStatus:"CONFIRMED",brokerConfirmed:true,brokerOrderId:"9001",
   symbol:"XAUUSD.a",direction:"BUY",brokerDealTickets:["503"],
   filledVolume:0.02,averageFillPrice:2350.2}
 }),/fill deals/);
});
