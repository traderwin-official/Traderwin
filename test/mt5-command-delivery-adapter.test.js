import test from "node:test";
import assert from "node:assert/strict";
import { createMt5PrepareEnvelope } from "../lib/mt5-command-envelope.js";
import {
  claimMt5PrepareDeliveries,
  acknowledgeMt5PrepareDelivery
} from "../lib/mt5-command-delivery-adapter.js";

const now = "2026-11-29T19:00:00.000Z";
const secret = "test-only-mt5-account-secret-with-at-least-32-bytes";
const terminal = Object.freeze({
  accountMode: "DEMO",
  accountRef: "exness-demo-primary",
  login: 12345678,
  server: "Exness-MT5Trial",
  terminalId: "exness-demo-terminal-01"
});
const envelope = createMt5PrepareEnvelope({
  commandId: "7f7f2d2a-7d21-4a65-9f7d-2f9b9d7d0001",
  idempotencyKey: "ytfx:DEMO:exness:0001",
  accountMode: terminal.accountMode,
  accountRef: terminal.accountRef,
  login: terminal.login,
  server: terminal.server,
  sequence: 1,
  createdAt: now,
  expiresAt: "2026-11-29T19:01:00.000Z",
  payload: {
    broker: "MT5",
    accountMode: terminal.accountMode,
    accountRef: terminal.accountRef,
    symbol: "XAUUSD",
    side: "BUY",
    volume: 0.01,
    executionAuthorized: false
  },
  secret
});

function row(overrides = {}) {
  return {
    command_id: envelope.commandId,
    lease_id: "8f8f2d2a-8d21-4a65-9f7d-2f9b9d7d0002",
    payload: envelope,
    payload_digest: envelope.payloadDigest,
    expires_at: envelope.expiresAt,
    lease_expires_at: "2026-11-29T19:00:15.000Z",
    delivery_attempt: 1,
    ...overrides
  };
}

function mockDb(data, error = null) {
  const calls = [];
  return {
    calls,
    db: {
      async rpc(name, args) {
        calls.push({ name, args });
        return { data, error };
      }
    }
  };
}

test("claims only signed PREPARE envelopes for the exact Exness DEMO terminal", async () => {
  const mock = mockDb([row()]);
  const deliveries = await claimMt5PrepareDeliveries({
    db: mock.db, terminal, secret, now
  });
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].payload.action, "PREPARE");
  assert.equal(deliveries[0].accountRef, terminal.accountRef);
  assert.equal(deliveries[0].server, terminal.server);
  assert.equal(deliveries[0].executionAuthorized, undefined);
  assert.equal(mock.calls[0].name, "traderwin_claim_mt5_prepare_commands");
  assert.equal(mock.calls[0].args.p_account_mode, "DEMO");
  assert.equal(mock.calls[0].args.p_login, terminal.login);
  assert.equal(mock.calls[0].args.p_broker_server, terminal.server);
});

test("rejects mismatched account, broker server, altered digest and expired leases", async () => {
  await assert.rejects(
    claimMt5PrepareDeliveries({
      db: mockDb([row()]).db,
      terminal: { ...terminal, login: 87654321 },
      secret, now
    }),
    /signed MT5 preparation envelope|mismatch/
  );
  await assert.rejects(
    claimMt5PrepareDeliveries({
      db: mockDb([row({ payload_digest: "a".repeat(64) })]).db,
      terminal, secret, now
    }),
    /does not match its signed envelope/
  );
  await assert.rejects(
    claimMt5PrepareDeliveries({
      db: mockDb([row({ lease_expires_at: now })]).db,
      terminal, secret, now
    }),
    /lease is expired/
  );
});

test("acknowledges terminal-local PREPARE storage only", async () => {
  const mock = mockDb(true);
  const delivery = (await claimMt5PrepareDeliveries({
    db: mockDb([row()]).db, terminal, secret, now
  }))[0];
  const result = await acknowledgeMt5PrepareDelivery({
    db: mock.db,
    terminal,
    secret,
    delivery,
    terminalStorageProof: {
      action: "PREPARE",
      storedLocally: true,
      executionAuthorized: false
    },
    now
  });
  assert.equal(result.state, "ACKNOWLEDGED");
  assert.equal(result.meaning, "TERMINAL_STORED_PREPARE_ONLY");
  assert.equal(result.executionAuthorized, false);
  assert.equal(mock.calls[0].name, "traderwin_ack_mt5_prepare_delivery");
  assert.equal(mock.calls[0].args.p_payload_digest, envelope.payloadDigest);
});

test("refuses acknowledgements without local-storage proof or for a different terminal", async () => {
  const delivery = (await claimMt5PrepareDeliveries({
    db: mockDb([row()]).db, terminal, secret, now
  }))[0];
  await assert.rejects(
    acknowledgeMt5PrepareDelivery({
      db: mockDb(true).db, terminal, secret, delivery,
      terminalStorageProof: { action: "PREPARE", storedLocally: false, executionAuthorized: false },
      now
    }),
    /requires proof/
  );
  await assert.rejects(
    acknowledgeMt5PrepareDelivery({
      db: mockDb(true).db,
      terminal: { ...terminal, server: "Different-Server" },
      secret, delivery,
      terminalStorageProof: { action: "PREPARE", storedLocally: true, executionAuthorized: false },
      now
    }),
    /mismatch/
  );
});

test("uses the shared REAL PREPARE track without granting REAL execution", async () => {
  const realTerminal = {
    ...terminal,
    accountMode: "REAL",
    accountRef: "exness-real-locked",
    login: 99887766,
    server: "Exness-Real",
    terminalId: "real-terminal-never-authorized"
  };
  const realEnvelope = createMt5PrepareEnvelope({
    commandId: "9f9f2d2a-9d21-4a65-9f7d-2f9b9d7d0003",
    idempotencyKey: "ytfx:REAL:exness:0001",
    accountMode: "REAL",
    accountRef: realTerminal.accountRef,
    login: realTerminal.login,
    server: realTerminal.server,
    sequence: 1,
    createdAt: now,
    expiresAt: "2026-11-29T19:01:00.000Z",
    payload: {
      broker: "MT5", accountMode: "REAL",
      accountRef: realTerminal.accountRef, executionAuthorized: false
    },
    secret
  });
  const realRow = row({
    command_id: realEnvelope.commandId,
    payload: realEnvelope,
    payload_digest: realEnvelope.payloadDigest
  });
  const mock = mockDb([realRow]);
  const result = await claimMt5PrepareDeliveries({
    db: mock.db, terminal: realTerminal, secret, now
  });
  assert.equal(result[0].accountMode, "REAL");
  assert.equal(result[0].payload.action, "PREPARE");
  assert.equal(mock.calls[0].args.p_account_mode, "REAL");
});
