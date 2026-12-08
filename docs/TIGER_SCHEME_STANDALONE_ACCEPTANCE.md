# Tiger Scheme AI Bot — MT5 DEMO acceptance

## Product boundary

Tiger Scheme is a separate, standalone MT5 Expert Advisor and execution product. It shares the canonical Young Tiger scalping decision engine with the website scalper, but it does not depend on the website Start/Stop command queue. It reuses the Traderwin license activation endpoint and is bound to one exact MT5 login and broker server.

This first execution build is DEMO-only. It rejects REAL/contest accounts at initialization and blocks new entries if the account identity changes. The license check never requests an MT5 master or investor password.

## Broker/server switching

The EA reads the active MT5 login and exact broker server from the terminal at runtime; broker names are not compiled into the EA. The license remains bound to one account at a time. A broker/account change is handled by the support-only `POST /api/admin/bot-license-transfer` operation, authenticated with `x-traderwin-admin-token`. Support must provide the exact current login/server and the exact destination login/server. The handler checks the active Tiger Scheme product and expiry, verifies the source binding, then uses a compare-and-swap update so a stale transfer cannot overwrite a newer binding. The same EA file and license key are then used on the destination DEMO account; no source edit or recompilation is needed.

This endpoint is not a public self-service route. Never send the admin token or license key in chat, and do not weaken the single-account binding. The destination account must still satisfy the EA's USD DEMO and MT5 hedging requirements.

## Included in this implementation

- Real MT5 market orders through the terminal's native trade API; no website paper-trade fallback.
- Entry acceptance now reconciles all broker deals for the exact order, checks magic/symbol/side/entry type, sums filled volume, and requires the matching live MT5 position before reporting a confirmed entry. Full closes likewise aggregate every deal for the exact close order and require the position to disappear. Broker-split fills are handled by aggregate volume; partial or ambiguous fills remain unresolved and are not treated as complete.
- Order filling policy is selected against the symbol's actual execution mode; unsupported modes fail closed rather than falling back to an invalid RETURN policy.
- The shared `/api/bot-license/scalping-decision` endpoint verifies the active standalone license is bound to the exact MT5 login/server, invokes the canonical strategy, and internally requires a fresh `ALLOW` from the same market-intelligence gate used by the website before returning an entry decision. It checks GDELT adverse-headline risk, BiQuote high-impact calendar risk, and the independent XAUS reference for XAUUSD. The EA no longer makes a duplicate market-gate network call.
- The endpoint accepts only the existing Tiger Scheme product license codes `MT5_GOLD_LIFETIME` and `MT5_GOLD_MONTHLY`; unrelated MT5 product licenses cannot call this gate for trading. It combines GDELT adverse-headline and BiQuote high-impact calendar checks with the shared `evaluateMarketConfluence` rules. It counts the licensed terminal candidate as one source only; it still requires four categories, at least three independent sources, fresh news/calendar clearance, acceptable spread, RR and directional agreement. External evidence must be minted by trusted server-side adapters.
- The EA validates the shared decision schema/version, exact instrument, direction, protective levels, strategy expiry and internal market-gate expiry. It sends fresh MT5 Bid/Ask and quote timestamp with completed candles; stale quotes, malformed candle history, BLACKOUT, UNKNOWN, provider failures or account mismatch return WAIT and block new entries.
- License activation and recurring verification against the exact MT5 login and broker server.
- Shared server-side M1/M5/M15/H1/H4 strategy decisions, including the same liquidity-sweep → reclaim → continuation, trend, momentum, volatility and spread filters used by the website MT5 DEMO runner. The EA does not calculate a separate local entry signal.
- One full-position stop-loss and one final take-profit; no partial exits, martingale or grid logic.
- Risk sizing from broker-calculated loss at the proposed stop, capped at 0.25% of equity per entry; rejects volume below broker minimum or insufficient free margin.
- Portfolio-wide open stop-risk ceiling of 2.0% of current equity across all Tiger Scheme positions and symbols. Existing positions with missing/invalid stops make the risk calculation invalid and block new entries.
- Maximum 15 bot-owned concurrent positions, an atomic terminal-wide entry lock across chart instances, persistent per-M1-signal-bar idempotency across restarts, broker spread/stops/freeze checks, and independent management by a fixed product magic number. The EA enforces the shared strategy's minimum/maximum reward-risk and broker stop constraints, and rejects attempts to loosen its configured risk, position-count, spread or license-refresh bounds.
- Broker-day equity loss guard at 20% of reconstructed day-start balance. If the limit is breached, bot positions are sent through the close workflow and the halt remains active. The halt is persisted in terminal Global Variables per account, magic number and broker-day key, so EA/terminal restarts or a temporary equity recovery cannot re-enable entries before the next broker day.
- Existing bot-owned DEMO positions continue to receive stop-ratchet and portfolio-profit protection even when license renewal fails or the entry gate is unavailable; only new entries are blocked. A triggered daily halt retries bot-owned closes on the timer until broker closure is confirmed.
- 70% favourable-movement stop ratchet that only tightens the stop and leaves TP unchanged.
- USD portfolio giveback guard: once peak bot floating profit reaches USD 20, close bot-owned positions if remaining floating profit falls to 80% of that peak. Both the peak and triggered liquidation state are persisted across EA restarts; the EA blocks new entries and retries closure until the account is flat, then clears the trigger.
- Separate MetaEditor compile job for both `YoungTigerBridge.mq5` and `TigerSchemeAI.mq5`.

## DEMO endpoint safety

- The feature-branch Vercel Preview environment routes both server-side `SUPABASE_URL` and browser-side `NEXT_PUBLIC_SUPABASE_URL` to the isolated Supabase project `mexyezwhojjjzojvdfzl`; the publishable anon key is also scoped to this preview branch. The production project URL and database are not the preview target.
- `DEMO_SUPABASE_URL` and `DEMO_SUPABASE_EXPECTED_PROJECT_REF` are branch-scoped. License activation, market-gate, scalping-decision and admin license handlers use the shared `resolveMt5LicenseDatabaseConfig` guard. On Vercel Preview they refuse to fall back to global production credentials.
- **Still required before license API testing:** add `DEMO_SUPABASE_SERVICE_ROLE_KEY` as a Vercel Secret, targeted only to Preview branch `feature/tiger-scheme-standalone-mt5-demo-parity-20261206`, using the service-role key from the isolated DEMO project. Do not use the production service-role key. Until this exact secret exists, license activation and decision endpoints intentionally return a configuration failure and no license mutation can occur.
- Other server-side preview routes receive the isolated DEMO URL while the global production service-role key does not match that project, so they cannot authenticate against the production database. Do not use preview for state-changing tests until the dedicated DEMO service-role secret is present and the deployment has been rebuilt.
- The EA API URL inputs now default to blank. During DEMO validation they must be set explicitly to approved non-production HTTPS endpoints for both license activation and shared decisions.
- The EA rejects the production host `traderwin-naq2.vercel.app` for these API inputs. Do not point a feature-branch EA at production services or a production database.

## Not yet release-approved

The code being present is not proof of a successful compile, successful broker fill, or safe operation on every broker. Do not distribute or enable this EA for customer use until all acceptance steps below pass. REAL trading is not supported by this build.

## Required acceptance before release

1. MetaEditor compiles both EAs with zero errors and zero warnings; the generated `.ex5` is retained as CI evidence.
2. Activate a valid standalone license on a dedicated MT5 DEMO login/server; confirm VERIFY succeeds on that same account.
3. Confirm wrong license, changed login, changed server, expired/revoked license, REAL account and netting account all fail closed.
4. Run on a broker DEMO terminal and verify each BUY/SELL order appears in the terminal with the expected magic number, volume, SL and TP.
5. Verify sizing against broker tick value, minimum volume, volume step, margin and stop/freeze levels for at least XAUUSD and one FX pair.
6. Exercise M1/M5/M15/H1/H4 alignment and sweep/reclaim/continuation vetoes; no trade may be opened when a required timeframe or quote is missing/stale.
7. Verify the 15-position cap across multiple chart instances, the 2.0% portfolio open-risk ceiling across symbols, independent position management, 70% stop ratchet, unchanged TP, manual-position exclusion, daily loss shutdown and persisted portfolio giveback guard.
8. Exercise full fill, multi-deal fill, partial fill, rejected order, missing deal ticket, wrong magic/symbol/side, missing live position and mismatched live volume. No ambiguous outcome may be reported as FILLED or blindly resent.
9. Run multiple chart instances for the same account and verify the shared entry lock enforces the 15-position cap and a single attempt per M5 signal. Restart MT5 and the EA during open positions; confirm existing broker SL/TP remain active, the peak guard is restored, and no duplicate entries are created from the same signal.
10. Keep the bot to one MT5 terminal instance per account during validation; terminal global-variable locks do not coordinate separate MT5 installations on different machines.
11. Disconnect/reconnect the terminal and broker; confirm the EA fails closed until license and market data are valid again.
12. Complete a monitored DEMO soak test and review actual broker deals, commissions, swaps, rejected orders and logs. Only then consider a separate release approval.

## Current limitations to close during validation

- The authenticated MT5 market-gate transport is implemented, but genuine external provider coverage remains incomplete. GDELT and BiQuote return UNKNOWN when they cannot prove source completeness, and the platform lacks enough independent sentiment/order-flow/liquidity adapters to meet the shared threshold. The gate therefore blocks entries until real source coverage is available.
- Broker-specific contract sizing, symbol suffixes, execution modes and filling policies require terminal testing for each supported broker.

## Shared market-intelligence gate parity (2026-12-06)
- The handler now uses the shared configured signed-evidence loader by default; it does not replace missing provider configuration with a test-only empty or permissive adapter.
- To permit the external corroboration stage, deployment must configure `MT5_INDEPENDENT_EVIDENCE_URL` (HTTPS), `MT5_INDEPENDENT_EVIDENCE_API_TOKEN`, `MT5_INDEPENDENT_EVIDENCE_HMAC_SECRET` (at least 32 characters), and `MT5_INDEPENDENT_EVIDENCE_SOURCES` (at least three unique source IDs). The upstream endpoint must return a complete, HMAC-signed `YT_INDEPENDENT_EVIDENCE_V1` envelope with fresh evidence plus complete, fresh news and calendar risk clearances. Missing, stale, incomplete, unsigned, untrusted or conflicting evidence blocks entries.
- These secrets must be set in the deployment environment, never embedded in the EA, committed to source control, or supplied by an MT5 client. Do not enable the gate in production until the provider endpoint and source allowlist have been independently validated.

- The shared decision endpoint validates the active MT5 license, exact bound login/server and DEMO scope, then runs the same shared market-intelligence confluence gate used by the website scalper. The separate market-gate endpoint remains available for independent checks but is not called twice by the EA.
- The strategy response is short-lived, no-store, bound to the requested terminal symbol and DEMO mode, and includes both the strategy expiry and the internal market-gate expiry. The EA requires the exact shared strategy version, a valid BUY/SELL decision, `executionAuthorized: false`, matching symbol and fresh expiries. WAIT, HTTP errors, expired responses, identity mismatch and malformed payloads block entry.
- Broker symbol suffixes map only to a fixed supported canonical instrument list for risk-source lookup; the response retains the original terminal symbol so the EA cannot reuse a clearance for another symbol.
- The server does not count client-supplied terminal evidence as independent external corroboration. Future independent evidence must come from trusted server-side provider adapters; the terminal candidate is only one source.
- Important current blocker: GDELT and BiQuote return UNKNOWN when they cannot prove source completeness, and the platform does not yet have enough independent sentiment/order-flow/liquidity adapters to satisfy the shared four-category, three-provider scalping threshold. Therefore the endpoint currently returns NO_TRADE and blocks new entries. This matches the website scalper's current WAIT behavior.
- MT5 Tools > Options > Expert Advisors must allow the HTTPS host used by the license and shared scalping-decision endpoints. These endpoints are not deployed to production by this branch; production remains untouched.

## Shared strategy-engine parity (required for website and standalone release)

The website scalper and standalone Tiger Scheme must be two execution clients of one canonical Young Tiger scalping decision engine. They must not independently generate entry signals from separate strategy implementations.

### Required architecture
- Keep one versioned strategy implementation in the shared server-side codebase (the same `lib/scalping-engine.js` and `lib/mt5-demo-scalping-strategy.js` decision path used by the website MT5 DEMO runner).
- The standalone EA must submit its fresh, account-bound MT5 market snapshot and candle history to an authenticated server endpoint that invokes that same canonical decision engine. The EA may perform broker-specific volume sizing, stop-distance validation, order submission, and position reconciliation only after receiving a fresh, owner/license/account/symbol-bound decision.
- The standalone EA's local EMA/RSI/ATR/sweep entry decision must not independently authorize an order. A missing, stale, malformed, mismatched, WAIT, or unavailable shared decision must fail closed and place no order.
- Both clients must consume the same versioned strategy configuration and decision schema: liquidity sweep → reclaim → continuation, multi-timeframe context, spread and quote freshness, confidence and minimum RR, and WAIT when evidence is insufficient.
- Both clients must enforce the same safety characteristics: DEMO-only execution during validation, maximum 15 bot exposures, 0.25% maximum risk per entry, 2.0% portfolio-wide open stop-risk ceiling, 20% broker-day loss halt, and USD 20 peak-floating activation with 20% maximum giveback. Execution adapters may add stricter broker constraints but may never loosen shared limits.
- Keep broker execution separate: website orders flow through its authenticated MT5 bridge/ledger; standalone orders flow through the licensed MT5 terminal EA. Each client must reconcile actual broker fills and positions and must never treat an accepted command as a confirmed fill.
- Add parity tests proving both clients call the same strategy version and configuration, and contract tests proving identical market snapshots produce the same BUY/SELL/WAIT decision before execution-specific sizing.
- A change to the canonical strategy or risk defaults must update both clients through the shared engine/configuration, with regression tests for both products in the same pull request.

### Implementation status (2026-12-06)

The shared-decision integration is now wired on this feature branch:

- `/api/bot-license/scalping-decision` validates the active standalone license against the exact MT5 login/server, DEMO mode, symbol, live quote and supplied completed candle sets, then invokes the canonical `analyseScalping` implementation from `lib/scalping-engine.js`.
- The endpoint uses the same strict `requireLiquiditySweepContinuation: true` configuration as `evaluateMt5DemoScalpingCycle` in `lib/mt5-demo-scalping-strategy.js`. It returns only a short-lived BUY/SELL decision after the independent market-risk gate passes; WAIT, stale, malformed, mismatched or unavailable responses remain non-executable.
- The standalone EA now submits M1, M5, M15, H1 and H4 candle context plus the live MT5 Bid/Ask quote, verifies the returned strategy version, instrument, expiry and protective levels, then verifies the short-lived server market-gate expiry and applies local broker sizing/stops before native MT5 order submission. The endpoint binds the decision to the active license and exact DEMO login/server; the EA does not implement a second, divergent signal or market-intelligence gate.
- `lib/scalping-policy.js` now owns the canonical strategy version and DEMO risk defaults. The website decision path and standalone endpoint import the same policy object for sweep-continuation requirements, 15-position exposure, 0.25% entry risk, 2% total open risk, 20% daily loss halt and USD 20 / 20% portfolio giveback protection; MQL5 mirrors these as hard upper bounds.
- The duplicate local MQL5 EMA/RSI/ATR/sweep entry calculation has been removed. Strategy changes now flow through the shared JavaScript engine. The EA polls for fresh continuation decisions on a one-second throttle rather than waiting for a new M5 candle.
- Higher-timeframe validation accepts broker-anchored H4 session boundaries and bounded Friday-to-Sunday market closures while continuing to reject malformed, stale and weekday-gap candle sequences.
- Website and standalone still use separate execution adapters: the website uses its paired MT5 bridge/ledger; Tiger Scheme submits and reconciles native terminal orders. The strategy endpoint never places or authorizes a broker order itself.

### Remaining release blockers

The source integration is **not yet DEMO-release complete**. The Node.js suite (including cross-product parity and shared-decision endpoint tests), serverless syntax checks, website DEMO UI checks, worker image build, disposable PostgreSQL migration checks, and MetaEditor compilation of both MT5 EAs have passed on commit `4d7e132347da5e9ad3ba24cc27028639200ce9e6` (Tiger Scheme and Young Tiger EA: 0 errors, 0 warnings). Keep both products DEMO-only and keep REAL locked until all of the following remaining items pass:

1. A fresh Vercel preview deployment for the latest branch commit is available and the endpoint is smoke-tested there. The previously inspected preview was READY, but its safe Supabase isolation has not been established; do not use it for mutating license operations.
2. A connected, license-bound MT5 DEMO account returns fresh decisions with matching symbol/account identity and verifies that WAIT/stale/error responses never open trades.
3. Broker-side DEMO tests confirm correct SL/TP placement, lot sizing, up-to-15 independent positions, fill/deal reconciliation, daily-loss halt, and peak-profit protection under real broker symbol precision, stop levels and execution modes.
4. The independent evidence feed and all required news/calendar/reference providers are configured and independently validated. Missing or UNKNOWN evidence must continue to block entries.
5. Website and standalone produce the same BUY/SELL/WAIT result for identical market snapshots before execution-specific sizing, and both retain the same shared risk limits.

Do not merge to production, distribute this branch as production-ready, or enable either REAL execution path until the remaining release blockers are closed and the user explicitly approves production release.

## DEMO execution permit (disabled by default)

The standalone decision endpoint returns `executionAuthorized: false` unless the server environment variable `MT5_DEMO_ORDER_EXECUTION_ENABLED` is exactly `true`. The market-intelligence gate remains a separate prerequisite and must return a fresh, matching DEMO `ALLOW` decision. The EA accepts only a short-lived response with `executionAuthorized: true`; otherwise it remains in WAIT and sends no entry.

Do not enable this variable until the EA has been compiled in MetaEditor and tested on a verified USD-denominated MT5 DEMO hedging account, with broker symbol specifications, stop distances, fills, duplicate-signal protection, risk limits and close/restart recovery verified. Keep it unset/false on production and for all REAL accounts. This switch does not enable website bridge order routing and does not authorize REAL trading.
