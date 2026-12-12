import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  decodeMt5ExecutionCommandRecord,
  encodeMt5ExecutionCommandRecord
} from "../services/mt5-bridge/execution-command-protocol.js";

const accountRef = "44444444-4444-4444-8444-444444444444";
const id = "55555555-5555-4555-8555-555555555555";
const nowMs = 1_800_000_000_000;
const common = {
  id, accountRef, accountMode:"DEMO",
  idempotencyKey:"execution:command:0001",
  expiresAt:new Date(nowMs + 30_000).toISOString()
};

const cases = [
  ["PLACE_MARKET_ORDER", {
    symbol:"XAUUSD", side:"BUY", volume:0.01,
    expectedPrice:2650.12, stopLoss:2648.12, takeProfit:2654.12, magicNumber:62026001
  }],
  ["CLOSE_POSITION", {
    positionTicket:"123456789", positionIdentifier:"987654321",
    volume:0.01, magicNumber:62026001
  }],
  ["CANCEL_ORDER", { orderTicket:"123456789", magicNumber:62026001 }],
  ["MODIFY_PROTECTION", {
    positionTicket:"123456789", positionIdentifier:"987654321",
    stopLoss:2649.12, takeProfit:2654.12, magicNumber:62026001
  }]
];

test("version-2 DEMO execution records round-trip each supported command", () => {
  for (const [commandType,payload] of cases) {
    const command = {...common, commandType, payload};
    const line = encodeMt5ExecutionCommandRecord(command,{nowMs});
    assert.ok(line.startsWith("YTMT5CMD2|"));
    assert.ok(line.endsWith("\n"));
    assert.deepEqual(
      decodeMt5ExecutionCommandRecord(line,{expectedAccountRef:accountRef,nowMs}),
      {...command,expiresAt:new Date(nowMs+30_000).toISOString()}
    );
  }
});

test("version-2 execution records reject REAL, expired, cross-account and unsupported commands", () => {
  const [commandType,payload] = cases[0];
  const valid = {...common,commandType,payload};
  assert.throws(()=>encodeMt5ExecutionCommandRecord({...valid,accountMode:"REAL"},{nowMs}));
  assert.throws(()=>encodeMt5ExecutionCommandRecord({...valid,commandType:"START_BOT"},{nowMs}));
  assert.throws(()=>encodeMt5ExecutionCommandRecord({...valid,expiresAt:new Date(nowMs+60_001).toISOString()},{nowMs}));
  const line=encodeMt5ExecutionCommandRecord(valid,{nowMs});
  assert.throws(()=>decodeMt5ExecutionCommandRecord(line,{expectedAccountRef:"77777777-7777-4777-8777-777777777777",nowMs}));
  assert.throws(()=>decodeMt5ExecutionCommandRecord(line,{expectedAccountRef:accountRef,nowMs:nowMs+31_000}));
});

test("market-order record rejects unsafe protective geometry and malformed numeric values", () => {
  const [commandType,payload] = cases[0];
  for (const changed of [
    {...payload,stopLoss:2651},
    {...payload,takeProfit:2649},
    {...payload,volume:0},
    {...payload,expectedPrice:NaN},
    {...payload,magicNumber:0},
    {...payload,symbol:"XAUUSD|REAL"}
  ]) assert.throws(()=>encodeMt5ExecutionCommandRecord({...common,commandType,payload:changed},{nowMs}));
});

test("v2 broker tickets stay within the signed 64-bit range supported by the MQL5 parser", () => {
  const payload = {
    positionTicket: "9223372036854775807",
    positionIdentifier: "9223372036854775807",
    volume: 0.01, magicNumber: 62026001
  };
  assert.doesNotThrow(() => encodeMt5ExecutionCommandRecord({
    ...common, commandType: "CLOSE_POSITION", payload
  }, { nowMs }));
  for (const key of ["positionTicket", "positionIdentifier"]) {
    assert.throws(() => encodeMt5ExecutionCommandRecord({
      ...common, commandType: "CLOSE_POSITION",
      payload: { ...payload, [key]: "9223372036854775808" }
    }, { nowMs }));
  }
});

test("position mutations require exact positive broker ticket identities and magic number", () => {
  for (const [commandType,payload] of cases.slice(1)) {
    const keys=Object.keys(payload);
    for (const key of keys) {
      const changed={...payload,[key]:key.toLowerCase().includes("ticket")||key==="positionIdentifier"?"0":-1};
      assert.throws(()=>encodeMt5ExecutionCommandRecord({...common,commandType,payload:changed},{nowMs}));
    }
  }
});

test("wire decoder rejects truncation, extra fields, non-ASCII and altered version", () => {
  const [commandType,payload]=cases[0];
  const line=encodeMt5ExecutionCommandRecord({...common,commandType,payload},{nowMs});
  for (const bad of [
    line.trimEnd(),
    line.replace("YTMT5CMD2","YTMT5CMD1"),
    line.trimEnd()+"|extra\n",
    line.replace("XAUUSD","XAUUSDé"),
    line.replace("|DEMO|","|REAL|")
  ]) assert.throws(()=>decodeMt5ExecutionCommandRecord(bad,{expectedAccountRef:accountRef,nowMs}));
});

test("MQL5 terminal includes the matching strict v2 parser with the same command grammar", async () => {
  const parser = await readFile(new URL("../mt5/Experts/YoungTigerExecutionProtocolV2.mqh", import.meta.url), "utf8");
  const bridge = await readFile(new URL("../mt5/Experts/YoungTigerBridge.mq5", import.meta.url), "utf8");
  assert.match(bridge, /#include "YoungTigerExecutionProtocolV2\.mqh"/);
  assert.match(parser, /YTMT5CMD2/);
  assert.match(parser, /PLACE_MARKET_ORDER/);
  assert.match(parser, /CLOSE_POSITION/);
  assert.match(parser, /CANCEL_ORDER/);
  assert.match(parser, /MODIFY_PROTECTION/);
  assert.match(parser, /YTExecV2Idempotency/);
  assert.ok(parser.includes("c==':'"), "MQL5 idempotency grammar accepts server colon separators");
  assert.ok(!parser.includes("c=='~'"), "MQL5 rejects characters the server encoder cannot emit");
  assert.ok(parser.includes("n>19"), "MQL5 ticket parser enforces signed 64-bit ticket bounds");
  assert.match(parser, /YTExecV2Ticket/);
  assert.match(parser, /expectedMagic/);
  assert.match(parser, /YTExecV2Magic/);
  assert.match(parser, /StringFormat\("%I64d",parsed\)==value/);
  assert.match(parser, /expiry-now>60/);
  assert.match(parser, /StringGetCharacter\(f\[6\],0\)=='0'/);
  assert.doesNotMatch(parser, /c==':'\) return false;/,
    "symbol grammar must not accept colon when the server encoder rejects it");
  assert.match(parser, /DEMO/);
  assert.match(parser, /YTExecV2JournalAppend/);
  assert.match(parser, /YTExecV2JournalFind/);
  assert.match(parser, /FileFlush\(handle\)/);
  assert.match(parser, /status=="PENDING"/);
  assert.match(parser, /if\(oldStatus!="PENDING"\) return false/);
  assert.match(parser, /n>19/);
  assert.doesNotMatch(parser, /OrderSend\s*\(/,
    "protocol parsing and journaling must not execute broker orders");
});
