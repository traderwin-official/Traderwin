# Tiger AI Analyst V3 — market structure layer

This feature extends the existing Market Analyst on top of the consolidated platform and external-factor candidate. It does not create another strategy engine or replace the existing market-intelligence gate.

## Structure features

- Confirmed swing highs and lows (two completed candles on each side).
- Bullish, bearish, mixed/ranging or unconfirmed structure from the latest two confirmed highs and lows.
- Descriptive BOS/CHOCH when the latest completed candle closes beyond a previously confirmed swing.
- Protected swing level and close-based intact/broken state.
- Wick-and-reclaim liquidity-sweep proxy.
- Latest three-candle fair-value gap in the recent 40-candle window, bounds, mitigation state and whether the latest close is inside it.
- The same analysis on M5, M15, H1 and H4. The selected and next-higher timeframe remain required by the existing analyst flow; other context frames are optional and explicitly report UNAVAILABLE on failure.

## Safety and interpretation

Pivots lag by design because they require right-hand confirmation. BOS/CHOCH are mechanical close-versus-pivot labels. Wick-and-reclaim does not prove resting institutional orders. FVGs are not guaranteed to be revisited. This uses completed OHLC only, not exchange-wide order books, institutional order flow or depth-of-market.

Structure is explanatory context, not a new directional vote. It cannot change the deterministic WAIT/BUY/SELL gate, trade levels, risk checks or execution permissions. The existing news, calendar, macro, positioning, yield and independent-evidence statuses remain subject to their own freshness, licensing and completeness checks. Missing evidence must not be treated as CLEAR.

Run `npm test` and all PR checks before merge. No production deployment, migration, provider secret or REAL execution is included.
