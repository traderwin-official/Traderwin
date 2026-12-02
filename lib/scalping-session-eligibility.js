export function scalpingSessionPermissions({hasOpenTrade = false} = {}) {
  // New website-paper entries are always disabled. Preserve only the ability
  // to reconcile an already-open legacy paper position to its exit.
  const entryEnabled = false;
  const manageOpen = hasOpenTrade === true;
  return {entryEnabled, manageOpen, include: manageOpen};
}
