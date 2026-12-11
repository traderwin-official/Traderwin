# MT5 DEMO entry admission and command enqueue

This is a staged server-side release component. It does not enable website order
submission and it does not change the STOP-only v1 terminal protocol.

## Required server inputs

The bridge service must construct all inputs internally:

- `binding`: the authenticated, pre-paired terminal binding, including its
  owner, account reference and `DEMO` mode.
- `decision`: the result of the shared server-side scalping engine for this
  exact account. A browser-provided direction, entry, stop or target is never
  an executable decision.
- `snapshot`: the most recent authenticated terminal snapshot for the same
  account, including USD balance/equity, positions and broker symbol metadata.
- `riskState`: the verified broker-day guard state for the same account.
  Missing, stale or unverified daily-loss/open-risk state must block admission.
- `config`: server-owned instrument approval, magic number, spread, position,
  daily-loss and portfolio-risk limits.

## Admission rules

`admitMt5DemoEntry` returns either a reason-coded WAIT/rejection or an
immutable `PLACE_MARKET_ORDER` payload. It checks DEMO binding identity,
decision provenance/account identity, signal and broker quote freshness,
approved instrument, spread, BUY/SELL protective geometry, recomputed reward
to risk, open-position risk evidence, daily loss, concurrent position count,
broker tick value/size and volume min/max/step. Volume is rounded down to the
broker's step and may not exceed either the per-entry or remaining portfolio
risk budget.

The current website DEMO policy caps configured risk at 0.50% per entry, 2%
aggregate open risk and 2% daily loss,
and 15 bot-owned concurrent positions. A broker symbol specification that
cannot support a safe lot calculation blocks the entry.

## Durable enqueue

`enqueueAdmittedMarketOrder` accepts only the immutable result of the
admission gate plus the paired DEMO binding. It calls the service-role-only
`mt5_enqueue_broker_market_order` RPC. The database independently requires
the exact account owner, DEMO mode, connected non-future heartbeat no older
than five seconds, a strict seven-field market-order payload, valid protective
geometry, short expiry and account-scoped idempotency. Reuse of an idempotency
key with a different payload is rejected.

The new RPC is separate from the existing STOP-only v1 claim function. The
existing v2 delivery feature flag remains disabled until the terminal poll,
execution, write-ahead recovery and broker-evidence lifecycle are complete.

## Completed server-side integration

The paired-account bridge now assembles the authenticated binding, current
terminal snapshot and verified broker-day guard state. During authenticated
v2 terminal polling, it calls the shared server-side strategy decision builder,
then the independent admission gate, and finally the service-role durable
enqueue RPC. The browser cannot supply executable levels or choose an account
reference. Each signal candle is idempotent across repeated polls.

The entry-cycle is covered by Node tests for safe enqueue, disabled/stopped/
REAL/stale/kill-switched accounts, broker permission failures, verified and
unverified open risk, pending-order risk reservation, WAIT decisions, enqueue
failure, repeated-signal idempotency and approved-symbol boundaries.

## Still required before any website execution release

1. The MQL5 bridge source now contains V2 polling, strict command parsing,
   guarded market entry, exact-ticket close, protection modification,
   persistent PENDING journalling and broker-history recovery. This is source
   integration only; MetaEditor compilation and broker acceptance remain
   outstanding.
2. Complete broker-verified continuation for partial fills/partial closes and
   pending-order cancellation. Until those exact broker states are proven,
   ambiguous and partial outcomes must remain unresolved and must never be
   blindly resubmitted or reported APPLIED.
3. Confirm each mutation is followed by a fresh broker snapshot and server
   independently verifies broker deals, resulting positions and protection
   before accepting APPLIED.
4. Compile both website bridge and standalone EA in MetaEditor and run paired
   USD DEMO acceptance for BUY, SELL, close, protection, duplicate delivery,
   restart/disconnect recovery, broker rejection, slippage and risk guards.
5. Re-run GitHub Actions on the final source head. No Production deploy,
   hosted migration or execution flag change is part of this staged work.

No REAL command, Production deployment, hosted migration or feature-flag
enablement is authorized by this work.


## Shared strategy and entry-cycle integration

The server-side decision builder now reuses `analyseScalping` and its current
strategy policy from the same shared engine used by the standalone EA. It
consumes the authenticated paired terminal's completed M1/M5/M15/H1/H4 candle
sets and broker bid/ask quote. It also runs the independent market-risk gate
(news, calendar and configured independent evidence); provider failure,
stale data, timeframe conflict or a missing liquidity-sweep continuation
returns WAIT. The resulting decision explicitly keeps
`executionAuthorized=false`.

The bridge entry-cycle orchestrator additionally requires:
- the authenticated terminal to identify itself as `DEMO_EXECUTION_V2`;
- bot enabled, emergency stop inactive, and all terminal/account/expert trade
  permissions true;
- a fresh USD DEMO snapshot and a verified broker-day guard snapshot for the
  exact same account and timestamp;
- verified stop-risk values for every bot-owned open position and pending
  order; both consume the 15-exposure limit and 2% aggregate risk budget;
- the current server-side strategy decision, independent market-gate expiry,
  and final lot-size admission before queue insertion.

The bridge runs this cycle during v2 terminal polling, before claiming queued
commands. The additional environment switch
`MT5_DEMO_AUTONOMOUS_ENTRIES_ENABLED` is passed through bridge startup and
defaults to false. The existing `MT5_EXECUTION_COMMAND_PROTOCOL_V2_ENABLED`
switch also remains false in the deployed environment. The current
`YoungTigerBridge.mq5` still reports TELEMETRY_ONLY or DEMO_CONTROL_V1 and
does not poll/execute v2 orders; therefore this new entry cycle cannot run
against the current terminal EA. It is a tested, disabled integration point,
not a claim of live website broker execution.


Entry idempotency is keyed to the completed M1 signal candle, instrument,
direction and strategy version rather than the changing live quote timestamp.
Repeated terminal polls therefore cannot create duplicate queue commands for
the same completed signal candle. If a retry presents changed levels for the
same signal key, the database rejects the changed payload instead of
substituting a new order.
