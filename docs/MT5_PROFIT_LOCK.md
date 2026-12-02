# MT5 DEMO scalping profit-lock policy

## Required behavior

For every bot-owned broker position, use the direction reported by MT5 (`POSITION_TYPE_BUY` or `POSITION_TYPE_SELL`) and the live executable close-side quote (BUY uses bid; SELL uses ask). As soon as that position has positive price movement, calculate a protective stop that locks 70% of the favorable entry-to-market movement:

- BUY: `entry + 0.70 * (bid - entry)`
- SELL: `entry - 0.70 * (entry - ask)`

This is a continuously ratcheting profit lock, not a one-time break-even move. Every fresh quote may tighten the stop as profit grows. A retracement must never loosen an existing stop. Round to the broker tick size in the conservative direction and respect the broker's stop/freeze levels. If the broker would reject the requested stop distance, retain existing protection and retry on a later quote; never move the stop farther away to make a modification pass.

The actual MT5 position SL is the visible on-terminal representation: when the broker confirms a successful `PositionModify`, the updated stop-loss line must appear on the chart and in the MT5 Trade/Positions view. The EA should also publish the applied stop price and modification result in position telemetry so the website can show the same confirmed value. A calculated/requested stop is not an applied stop until MT5 confirms it.

## Direction and safety

Direction is not guessed from an AI label or candle prediction. It is read from the broker's open position type. Apply the policy independently to each bot-owned position, keyed by its MT5 position ticket and symbol. Do not modify manual positions. Never remove or loosen an existing SL. Keep the 15-position cap, DEMO-only command authorization, account binding, fresh-quote checks, risk limits and REAL lock as independent gates.

## Accounting note

The 70% applies to favorable price movement from entry, before commission, swap and slippage. It is not a guarantee of net realized profit. Broker stop-distance/freeze restrictions, gaps and execution slippage can affect the final fill. A protective stop is not guaranteed to execute at its exact trigger price.

## Implementation status

The pure calculation helper and deterministic unit tests are implemented in this branch. The MT5 EA has not yet been wired to call `CTrade::PositionModify`, and the MQL5 source has not been compiled or tested on a broker DEMO account. Therefore this policy is not active in a terminal yet, and Start Bot must remain disabled until the complete EA/bridge order lifecycle and on-terminal confirmation are validated.