import test from "node:test";
import assert from "node:assert/strict";
import { createBrokerInstrumentMapper } from "../lib/broker-instrument-mapping.js";

const mapping = {
  broker: "EXNESS_MT5",
  server: "Exness-MT5Trial",
  canonicalSymbol: "XAUUSD",
  brokerSymbol: "XAUUSDm",
  verified: true,
  metadata: {
    contractSize: 100,
    baseCurrency: "XAU",
    quoteCurrency: "USD",
    digits: 2,
    tickSize: 0.01,
    minVolume: 0.01,
    volumeStep: 0.01
  }
};

test("resolves only an exact verified broker, server and canonical instrument mapping", () => {
  const mapper = createBrokerInstrumentMapper([mapping]);
  assert.equal(mapper.resolve({
    broker: "EXNESS_MT5", server: "Exness-MT5Trial", canonicalSymbol: "xauusd"
  }).brokerSymbol, "XAUUSDm");
  assert.equal(mapper.resolve({
    broker: "EXNESS_MT5", server: "Exness-MT5Real", canonicalSymbol: "XAUUSD"
  }), null);
  assert.equal(mapper.resolve({
    broker: "FXPRO_MT4", server: "Exness-MT5Trial", canonicalSymbol: "XAUUSD"
  }), null);
});

test("does not infer aliases such as GOLD or frxXAUUSD", () => {
  const mapper = createBrokerInstrumentMapper([mapping]);
  assert.equal(mapper.resolve({
    broker: "EXNESS_MT5", server: "Exness-MT5Trial", canonicalSymbol: "GOLD"
  }), null);
  assert.equal(mapper.resolve({
    broker: "EXNESS_MT5", server: "Exness-MT5Trial", canonicalSymbol: "frxXAUUSD"
  }), null);
});

test("rejects unverified, incomplete and duplicate mappings", () => {
  assert.throws(() => createBrokerInstrumentMapper([{ ...mapping, verified: false }]), /verified/);
  assert.throws(() => createBrokerInstrumentMapper([{
    ...mapping, metadata: { ...mapping.metadata, contractSize: 0 }
  }]), /metadata/);
  assert.throws(() => createBrokerInstrumentMapper([mapping, mapping]), /Duplicate/);
});
