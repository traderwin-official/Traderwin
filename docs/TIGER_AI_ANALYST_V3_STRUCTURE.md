# Tiger AI Analyst V3 — completed-candle market structure

This upgrade adds a deterministic Smart Money Concepts-style context layer to the existing authenticated Market Analyst. It is not a second strategy engine and does not replace the existing strategy candidate, market-intelligence quality gate, risk controls, or broker adapters.

## Added analysis

For the requested timeframe and its already-fetched next-higher timeframe, the analyst now reports:

- Confirmed swing highs and lows using two candles on each side of a pivot.
- Structural classification from the latest two confirmed swing highs and lows: bullish, bearish, mixed/ranging, or unconfirmed.
- A descriptive BOS/CHOCH event when the latest completed candle closes beyond the latest previously confirmed swing.
- A protected swing level and whether the latest close has invalidated it.
- A liquidity-sweep proxy when the latest completed candle wicks beyond a previously confirmed swing and closes back through that level.
- The most recent three-candle fair-value gap found in the recent 40-candle window, its bounds, whether it has been fully mitigated, and whether the latest close is inside it.

The result is attached to the candidate's indicator context and returned separately as `structureAnalysis` and `higherStructureAnalysis`. The Smart Analyst screen displays the selected and higher-timeframe structure summary. The optional AI commentary receives this same structured context as part of the candidate input.

## Important interpretation limits

- Pivots are only confirmed after the two right-hand candles close; swing labels necessarily lag.
- BOS/CHOCH labels are mechanical close-versus-pivot descriptions. They are not proof of institutional intent.
- A wick-and-reclaim is a liquidity-sweep proxy, not direct observation of resting orders or a liquidity provider's book.
- Three-candle FVGs are price-gap patterns; they are not guaranteed to be revisited or respected.
- The module uses completed OHLC candles only. It does not inspect tick-level order flow, depth of market, exchange-wide futures volume, or broker order books.
- This context does not add a directional vote, alter the deterministic WAIT/BUY/SELL gate, create or modify trade levels, or authorize execution.
- A technical quality score is not a probability of profit. Backtesting with spread, commission, slippage and out-of-sample validation is required before judging strategy performance.

## Validation

The new unit tests cover insufficient and malformed candle history, the structure result contract, explicit FVG status, and the permanent `executionAuthorized: false` boundary. Run with `npm test` in the repository checkout. The branch must pass its full existing CI before integration; this documentation and code do not certify a live provider or profitable strategy.
