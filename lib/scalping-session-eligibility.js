export function scalpingSessionPermissions({hasOpenTrade = false} = {}) {
  // New entries are always disabled for the retired website-paper system. Preserve only the ability
  // to reconcile an already-open legacy paper position to its exit.
  const entryEnabled = false;
  const manageOpen = hasOpenTrade === true;
  return {entryEnabled, manageOpen, include: manageOpen};
}
