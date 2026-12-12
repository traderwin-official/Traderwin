import test from "node:test";
import assert from "node:assert/strict";
import { runMt5DemoEntryCycle } from "../lib/mt5-demo-entry-cycle.js";

const nowMs = 1_800_000_000_000;
const binding = {
  accountRef: "12345678-1234-4234-8234-123456789012",
  accountMode: "DEMO", userId: "user-1",
  brokerLogin: "12345678", brokerServer: "Broker-Demo"
};
const heartbeat = {
  accountRef: binding.accountRef, accountMode: "DEMO",
  login: binding.brokerLogin, server: binding.brokerServer,
  eaExecutionMode: "DEMO_EXECUTION_V2",
  timestamp: new Date(nowMs).toISOString(),
  terminalConnected: true, brokerConnected: true,
  botEnabled: true, killSwitchActive: false,
  terminalTradeAllowed: true, mqlTradeAllowed: true,
  accountTradeAllowed: true, expertTradeAllowed: true
};
const decision = {
  status: "DECISION", executionReady: true, executionAuthorized: false,
  marketGateExpiresAtUnix: Math.floor(nowMs / 1000) + 5,
  marketDataSource: "MT5", brokerAccountRef: binding.accountRef,
  direction: "BUY", instrument: "XAUUSD", entry: 2650.12,
  stopLoss: 2648.12, takeProfit: 2654.12, riskReward: 2,
  signalAsOf: new Date(nowMs).toISOString(), signalCandleEpoch: Math.floor(nowMs / 1000) - 60,
  strategyVersion: "SHARED_SCALPING_ENGINE_V1"
};
const snapshot = {
  accountRef: binding.accountRef, accountMode: "DEMO",
  login: binding.brokerLogin, server: binding.brokerServer,
  accountCurrency: "USD", balance: 10000, equity: 10000,
  freeMargin: 9000, timestamp: new Date(nowMs).toISOString(),
  positions: [], pendingOrders: [],
  symbols: [{
    symbol: "XAUUSD", bid: 2650.10, ask: 2650.12,
    point: 0.01, quoteTimeMsc: nowMs,
    tradeTickSize: 0.01, tradeTickValueLoss: 1,
    volumeMin: 0.01, volumeMax: 100, volumeStep: 0.01,
    tradeMode: 4, stopsLevelPoints: 0
  }]
};
const guardState = {
  accountRef: binding.accountRef, dayStartBalance: 10000,
  lastSnapshotAt: snapshot.timestamp
};
const deps = {
  enabled: true, binding, heartbeat, snapshot, guardState,
  botMagicNumber: 62026001, now: () => nowMs,
  decisionBuilder: async () => decision,
  enqueueAdmittedMarketOrder: async args => ({ state: "QUEUED", ...args })
};
const run = (overrides = {}) => runMt5DemoEntryCycle({ ...deps, ...overrides });

test("queues only a shared-strategy, independently cleared, risk-admitted DEMO entry", async () => {
  const result = await run();
  assert.equal(result.status, "QUEUED");
  assert.equal(result.command.state, "QUEUED");
  assert.equal(result.command.admission.command.volume, 0.25);
  assert.match(result.command.idempotencyKey, /^yt-entry:[a-f0-9]{64}$/);
  assert.equal(result.command.admission.command.side, "BUY");
});

test("disabled, stopped, REAL, stale, kill-switched and unpermitted accounts cannot enqueue", async () => {
  for (const overrides of [
    { enabled: false },
    { binding: { ...binding, accountMode: "REAL" } },
    { heartbeat: { ...heartbeat, botEnabled: false } },
    { heartbeat: { ...heartbeat, killSwitchActive: true } },
    { heartbeat: { ...heartbeat, expertTradeAllowed: false } },
    { heartbeat: { ...heartbeat, eaExecutionMode: "TELEMETRY_ONLY" } },
    { heartbeat: { ...heartbeat, timestamp: new Date(nowMs - 6000).toISOString() } },
    { snapshot: { ...snapshot, accountCurrency: "KES" } },
    { guardState: { ...guardState, lastSnapshotAt: new Date(nowMs - 1000).toISOString() } }
  ]) {
    const result = await run(overrides);
    assert.equal(result.status, "WAIT");
  }
});

test("unverified bot or pending-order risk blocks the cycle; verified pending risk is reserved", async () => {
  const pending = {
    ticket: "1001", magic: 62026001,
    stopRiskStatus: "UNKNOWN", stopRiskAccountCurrency: 0
  };
  assert.equal((await run({ snapshot: { ...snapshot, pendingOrders: [pending] } })).reason,
    "OPEN_OR_PENDING_RISK_UNVERIFIED");
  const verified = { ...pending, stopRiskStatus: "VERIFIED", stopRiskAccountCurrency: 10 };
  let captured;
  const result = await run({
    snapshot: { ...snapshot, pendingOrders: [verified] },
    enqueueAdmittedMarketOrder: async args => { captured = args; return { state: "QUEUED" }; }
  });
  assert.equal(result.status, "QUEUED");
  assert.equal(captured.admission.audit.pendingOrders, 1);
  assert.equal(captured.admission.audit.openRiskCurrency, 10);
});

test("WAIT decisions, failed admission and enqueue errors never report a queued order", async () => {
  assert.equal((await run({ decisionBuilder: async () => ({ status: "WAIT", reason: "NO_SETUP" }) })).reason,
    "NO_SERVER_APPROVED_DEMO_ENTRY");
  assert.equal((await run({ snapshot: { ...snapshot, equity: 100, freeMargin: 50 } })).reason,
    "NO_SERVER_APPROVED_DEMO_ENTRY");
  assert.equal((await run({ enqueueAdmittedMarketOrder: async () => { throw new Error("db down"); } })).reason,
    "DEMO_COMMAND_ENQUEUE_FAILED");
});

test("the same account and signal produce the same idempotency key on repeated cycles", async () => {
  let first, second;
  await run({ enqueueAdmittedMarketOrder: async args => { first = args.idempotencyKey; return { state: "QUEUED" }; } });
  await run({ enqueueAdmittedMarketOrder: async args => { second = args.idempotencyKey; return { state: "QUEUED" }; } });
  assert.equal(first, second);
});


test("server configuration cannot broaden the approved DEMO instrument universe", async () => {
  assert.equal((await run({ env: { MT5_DEMO_APPROVED_SYMBOLS: "EURUSD,GBPUSD" } })).reason,
    "NO_APPROVED_DEMO_INSTRUMENT_CONFIGURED");
  const result = await run({
    env: { MT5_DEMO_APPROVED_SYMBOLS: "frxXAUUSD,EURUSD" },
    snapshot: { ...snapshot, symbols: [{ ...snapshot.symbols[0], symbol: "frxXAUUSD" }] },
    decisionBuilder: async ({ instrument }) => ({
      ...decision, instrument,
      entry: 2650.12, signalAsOf: new Date(nowMs).toISOString()
    })
  });
  assert.equal(result.status, "QUEUED");
  assert.equal(result.command.admission.command.symbol, "frxXAUUSD");
});
