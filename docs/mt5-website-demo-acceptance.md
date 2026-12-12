# Young Tiger FX MT5 website DEMO acceptance procedure

Status: **IMPLEMENTED IN SOURCE; NOT YET RELEASE-ACCEPTED.** The bridge EA now has V2 polling, strict parsing, guarded broker entry/close/protection, persistent PENDING journalling and broker-history reconciliation. MetaEditor compilation and paired DEMO acceptance remain outstanding.
This document is the single laptop acceptance checklist for the future release candidate. It is not permission to enable execution, deploy Production, or place a live order.

## Non-negotiable safety settings

- Use a fresh **USD-denominated MT5 DEMO** account only. Confirm the terminal shows DEMO and USD before proceeding.
- Do not use a REAL account, prop-firm account, or funded account for this test.
- Do not change the Production environment, Production URL, Supabase hosted schema, Railway resources, or paid plan.
- Keep website REAL trading locked.
- Until the V2 executor has passed source review, final CI/database checks, MetaEditor compilation and paired DEMO acceptance, keep:
  - `InpEnableDemoCommandControl = false`
  - `InpEnableDemoExecutionProtocolV2 = false`
  - `InpEmergencyStopActive = true`
  - `MT5_EXECUTION_COMMAND_QUEUE_ENABLED = false`
  - `MT5_EXECUTION_COMMAND_PROTOCOL_V2_ENABLED = false`
  - `MT5_DEMO_AUTONOMOUS_ENTRIES_ENABLED = false`
- Never switch these controls on merely to see whether something works. A separate explicit DEMO release approval is required after the code and CI gates pass.

## Phase A — terminal and account identity

1. On the Windows laptop, open MetaTrader 5 and sign in to the selected DEMO account.
2. In the terminal, confirm the account type is **Demo**, the account currency is **USD**, and the broker server shown in the account details is the intended DEMO server.
3. Open **File → Open Data Folder**. Do not delete or overwrite existing EA files or account data.
4. Open MetaEditor from MT5 with **F4**.
5. Open `mt5/Experts/YoungTigerBridge.mq5` and confirm the matching include file `YoungTigerExecutionProtocolV2.mqh` is beside it under `MQL5/Experts`.
6. Compile the bridge only after the V2 executor implementation is complete. Record the MetaEditor result text, including errors and warnings. A successful compile is required; a parser-only include is not evidence of execution support.

## Phase B — safe telemetry pairing (no orders)

1. Use the Young Tiger FX DEMO pairing screen to create or verify the terminal binding. Copy the account reference and one-time terminal token into the EA inputs on the laptop; never send the token in chat or paste it into a public issue.
2. Set the bridge URL to the exact DEMO bridge URL supplied by the platform. Do not guess a host.
3. In MT5, open **Tools → Options → Expert Advisors** and allow WebRequest only for that exact HTTPS bridge host.
4. Attach the bridge EA to the approved gold chart and set the exact paired account reference, token, broker URL, and configured bot magic number.
5. Leave V1 command control and V2 execution disabled, with the emergency stop active.
6. Confirm the Experts/Journal text shows DEMO account validation, bridge initialization, successful heartbeat and fresh snapshots. With V2 disabled, the bridge must remain in telemetry/control-only mode and must not poll executable orders.
7. Confirm the website reports the same account reference, broker login/server, DEMO mode, USD currency, current heartbeat and current snapshot.
8. Confirm no broker order was opened, modified or closed during this phase.

## Phase C — V2 execution acceptance (only after the code release gate)

Do not perform this phase until the current V2 implementation has passed MetaEditor compilation, final CI/database gates and a separate explicit DEMO release approval. The code is now wired in source, but this is not proof that the broker accepts or correctly processes the requests.

When separately authorized for a controlled DEMO test:

1. Use a dedicated DEMO account with no manual positions or pending orders. Record its starting balance and equity.
2. Verify the website and terminal show the same paired DEMO identity and fresh broker snapshot.
3. Enable only the approved DEMO Preview bridge and V2 test switches after written release approval. The EA inputs `InpEnableDemoExecutionProtocolV2` and `InpEmergencyStopActive` are separate safeguards; verify the emergency stop is deliberately released only for the controlled test. Keep all Production and REAL switches disabled.
4. Run the controlled test cases in this order:
   - one valid BUY market order with broker-calculated volume, SL and one final TP;
   - one valid SELL market order;
   - duplicate delivery of the same command (must not create a second order);
   - terminal restart after a durable PENDING journal record (must reconcile history before any retry);
   - network disconnect and reconnect (must not blindly resubmit an ambiguous send);
   - exact-ticket close and protection modification;
   - broker partial fill/partial close (must remain unresolved; no blind retry; record whether manual reconciliation or a controlled unwind is required);
   - stale quote, excessive spread, invalid stop distance, wrong account, REAL account, expired command and kill switch (must all block);
   - 15-exposure limit, 0.50% per-entry risk cap, 2.00% aggregate open-risk cap and 2.00% daily-loss halt.
5. For each case, record the terminal Experts/Journal text, broker order/deal/position ticket, website command state and reconciliation result. Never send credentials or tokens.
6. A command may be reported APPLIED only when the server independently verifies the matching broker deal and live position/protection state. A terminal message alone is not proof.
7. Stop the bot, verify the server records STOPPED, verify no bot-owned pending orders remain, and verify existing positions retain broker-side SL/TP protection.

## Required acceptance evidence

The release is accepted only when all of the following are true:

- MetaEditor compiles the final bridge EA without errors.
- GitHub Actions unit, syntax, worker-build and disposable-PostgreSQL migration/integration checks pass on the final commit.
- Every test case above has a matching terminal record, broker history evidence and server reconciliation record.
- Repeated delivery, terminal restart and ambiguous network outcomes produce no duplicate exposure; pending intents are reconciled against broker history before any retry. Partial fills/closes remain blocked from APPLIED unless the complete requested quantity and resulting broker state are verified.
- Website and standalone report the same shared strategy version and DEMO risk policy: 0.50% maximum risk per entry, 2.00% maximum aggregate open risk, 2.00% daily-loss limit, 15 maximum bot exposures and 8-point spread cap.
- REAL remains locked and Production has not been changed without separate approval.

## What to send back

Text only is sufficient. Send the exact MetaEditor compile summary first. For terminal tests, type the relevant Experts/Journal lines and the visible broker result (order/deal/position ticket and final status). Do not send passwords, license keys, bridge tokens or other secrets. Screenshots are not required.
