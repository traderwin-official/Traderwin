export function scalpingSessionPermissions({hasOpenTrade = false} = {}) {
  // Website paper entry generation is retired. Keep legacy open-trade
  // reconciliation eligible until any historical positions are settled.
  const manageOpen = hasOpenTrade === true;
  return {
    entryEnabled: false,
    manageOpen,
    include: manageOpen
  };
}
