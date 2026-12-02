/**
 * Legacy Deriv website-paper scalping has been retired.
 * New entries are always disabled here. Existing virtual ledger positions
 * remain eligible for reconciliation only until the legacy ledger is drained.
 * Broker-connected MT5 DEMO execution uses a separate adapter and must never
 * fall back to this paper worker.
 */
export function scalpingSessionPermissions({hasOpenTrade = false} = {}) {
  const entryEnabled = false;
  const manageOpen = hasOpenTrade === true;
  return {entryEnabled, manageOpen, include: manageOpen};
}
