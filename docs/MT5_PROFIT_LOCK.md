# MT5 DEMO scalping profit-lock policy

## Two independent exit paths

Every bot-owned open position retains its original take-profit (TP). The position can close through either the broker's TP or its protective moving stop-loss (SL). The profit-lock manager only tightens SL; it never changes TP, entry, volume, strategy direction or opens/closes positions itself.

Direction comes from the open MT5 position type, not an AI guess. For BUY, use Bid and keep the moving SL strictly above entry and strictly below TP. For SELL, use Ask and keep the moving SL strictly below entry and strictly above TP. At positive favourable price movement, target a lock of 70% of that movement: BUY SL = entry + 0.70 × (Bid − entry); SELL SL = entry − 0.70 × (entry − Ask).

Re-evaluate each bot-owned position on fresh quotes. As profit increases, ratchet SL in the profitable direction. Never loosen an existing SL on retracement. Respect tick size and both broker stop-level and freeze-level distance constraints before requesting a modification. If the broker cannot accept a tighter SL, retain the existing SL and retry later. The TP remains unchanged, so either TP or SL can independently close the trade.

## Engine isolation

This is a separate protective position-management layer, not a replacement strategy or order engine. It must run only on positions positively identified as Young Tiger bot-owned (magic number plus account binding), and process each ticket independently. It must not touch manual positions, issue entry/close orders, alter volume, rewrite TP, change direction, bypass the 15-position/risk/session/kill-switch gates, or interfere with command execution. A stop update is complete only after MT5 confirms the broker-side PositionModify result; report the confirmed SL and result in telemetry.

## Visibility and limits

The confirmed SL must be visible on the MT5 chart and Trade/Positions panel. The 70% is a percentage of favourable price movement, not guaranteed net account-currency profit; commission, swap, gaps, slippage, stop/freeze restrictions and execution conditions affect realized results.

## Implementation status

The calculation helper and deterministic tests define the policy, strict TP boundary, and conservative stop/freeze-distance checks. The EA source is still telemetry-only and has not yet been wired to call CTrade::PositionModify, compiled in MetaEditor or tested against a broker DEMO account. Therefore this feature is not active yet. Keep Start Bot disabled and REAL locked until full terminal execution and regression validation pass.