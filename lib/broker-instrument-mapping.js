const validText = value => typeof value === "string" && value.trim().length > 0;
const finitePositive = value => typeof value === "number" && Number.isFinite(value) && value > 0;

function keyPart(value, label) {
  if (!validText(value) || value.length > 80) throw new TypeError(`Invalid ${label}.`);
  return value.trim();
}

/**
 * Explicit, account/server-scoped instrument mapping.
 * No fuzzy aliases are inferred: broker symbols must be configured and their
 * contract metadata verified by the broker adapter before trading is enabled.
 */
export function createBrokerInstrumentMapper(entries = []) {
  if (!Array.isArray(entries)) throw new TypeError("Instrument mappings must be an array.");
  const mappings = new Map();
  for (const entry of entries) {
    const broker = keyPart(entry?.broker, "broker code");
    const server = keyPart(entry?.server, "broker server");
    const canonical = keyPart(entry?.canonicalSymbol, "canonical symbol").toUpperCase();
    const brokerSymbol = keyPart(entry?.brokerSymbol, "broker symbol");
    const metadata = entry?.metadata;
    if (!/^[A-Z][A-Z0-9_]{1,31}$/.test(broker) ||
        !/^[A-Z0-9._-]{1,32}$/.test(canonical) ||
        !/^[A-Za-z0-9._-]{1,40}$/.test(brokerSymbol) ||
        entry?.verified !== true ||
        !metadata || !finitePositive(metadata.contractSize) ||
        !validText(metadata.baseCurrency) || !validText(metadata.quoteCurrency) ||
        !Number.isSafeInteger(metadata.digits) || metadata.digits < 0 || metadata.digits > 12 ||
        !finitePositive(metadata.tickSize) || !finitePositive(metadata.minVolume) ||
        !finitePositive(metadata.volumeStep)) {
      throw new TypeError("Instrument mapping requires verified identity and complete positive contract metadata.");
    }
    const id = [broker, server, canonical].join("|");
    if (mappings.has(id)) throw new TypeError(`Duplicate instrument mapping: ${id}`);
    mappings.set(id, Object.freeze({
      broker, server, canonicalSymbol: canonical, brokerSymbol,
      metadata: Object.freeze({ ...metadata }), verified: true
    }));
  }
  return Object.freeze({
    resolve({ broker, server, canonicalSymbol }) {
      if (!validText(broker) || !validText(server) || !validText(canonicalSymbol)) return null;
      return mappings.get([broker, server, canonicalSymbol.toUpperCase()].join("|")) || null;
    },
    list() { return [...mappings.values()]; }
  });
}
