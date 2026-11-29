import test from "node:test";
import assert from "node:assert/strict";
import {
  getMt5ModePolicy,
  assertMt5ModeActionAllowed,
  assertMt5AccountBinding
} from "../lib/mt5-account-mode-policy.js";

test("DEMO and REAL share one protocol track but remain independently release-gated", () => {
  const demo = getMt5ModePolicy("DEMO");
  const real = getMt5ModePolicy("REAL");
  assert.equal(demo.protocolTrack, "SHARED_MT5_V1");
  assert.equal(real.protocolTrack, demo.protocolTrack);
  assert.equal(demo.canPrepare, true);
  assert.equal(real.canPrepare, true);
  assert.equal(demo.canSubmit, false);
  assert.equal(real.canSubmit, false);
  assert.equal(real.releaseState, "REAL_LOCKED");
});

test("only non-executable preparation is currently permitted in either account mode", () => {
  for (const mode of ["DEMO", "REAL"]) {
    assert.equal(assertMt5ModeActionAllowed(mode, "PREPARE").canPrepare, true);
    for (const action of ["SUBMIT", "MODIFY", "CLOSE"]) {
      assert.throws(() => assertMt5ModeActionAllowed(mode, action), /disabled|locked|requires a separate/i);
    }
  }
  assert.throws(() => assertMt5ModeActionAllowed("LIVE", "PREPARE"), /DEMO or REAL/);
});

test("terminal binding requires exact mode, account reference, numeric login and broker server", () => {
  const command = {
    accountMode: "DEMO", accountRef: "mt5-demo-1",
    login: 123456, server: "Broker-Demo"
  };
  const terminal = { ...command };
  assert.equal(assertMt5AccountBinding(command, terminal), true);
  for (const patch of [
    { accountMode: "REAL" }, { accountRef: "other" },
    { login: 654321 }, { server: "Broker-Live" }
  ]) {
    assert.throws(() => assertMt5AccountBinding(command, { ...terminal, ...patch }), /mismatch/);
  }
  assert.throws(() => assertMt5AccountBinding({ ...command, login: "123456" }, terminal), /mismatch/);
});
