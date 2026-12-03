# MT5 terminal JSON parser selection audit

Date: 2026-12-03
Scope: terminal-side command transport for the DEMO-only Young Tiger MT5 EA.

## Decision

Do not vendor the legacy `JAson.mqh` candidate from `oluwadunsin/MT5-JSON` into the trading EA yet. Its repository advertises an MIT license, but the inspected parser implementation is not strict enough to trust as the boundary for broker commands without a maintained, reviewed hardening fork and native MetaEditor validation.

## Findings from source inspection

The candidate exposes a convenient `CJAVal.Deserialize` API, but the inspected implementation has behaviours that are unsuitable for a command boundary without changes and dedicated tests:

- The number scanner accepts a broader character sequence than JSON's number grammar (including leading plus and loosely formed decimal/exponent sequences).
- The string escape scanner's default branch does not reject every invalid escape sequence.
- The string overload calls the parser but does not establish that the entire response was consumed with only legal trailing whitespace.
- The implementation is an older codebase; repository presence and an MIT license are not evidence of active maintenance, correctness, or MetaEditor compatibility with this EA.

The library must not be treated as safe merely because ordinary JSON examples deserialize.

## Required acceptance criteria

Before any EA command is parsed or dispatched, the chosen parser and wrapper must pass all of the following:

1. Reject malformed JSON, trailing non-whitespace bytes, duplicate object keys, invalid escapes, invalid UTF-8, invalid number forms, truncated strings/objects/arrays and unexpected token types.
2. Bound the HTTP response size, nesting depth, array lengths, string lengths and total token count before allocating large structures.
3. Require the exact protocol version, account reference, DEMO mode, command UUID, idempotency key, command type and expiry fields. Reject missing, extra or wrongly typed security-critical fields.
4. Reject a command whose account reference or mode differs from the terminal's current verified account.
5. Permit only the explicitly enabled command allowlist. The first release is control-only (START_BOT / STOP_BOT); order, close, protection and emergency commands remain rejected until their separate implementation and tests are complete.
6. Never interpret server text as MQL code, a symbol alias, a file path, or an arbitrary trade instruction.
7. Test parser behaviour with positive and negative fixtures in an automated host-side suite, then compile the exact vendored source and EA with MetaEditor and retain compiler output.

## Safe implementation sequence

- Select a maintained parser with a compatible permissive license, or fork a parser only after a complete strictness review.
- Pin the upstream commit, preserve its license and attribution, and record the source hash.
- Add a narrow typed wrapper for the fixed command envelope; keep parsing separate from command authorization.
- Persist command ID and idempotency key before any side effect. On timeout/restart, reconcile terminal state and broker history; never blindly replay an uncertain market order.
- Keep queue/protocol feature flags off until the compiled EA passes DEMO terminal tests.

## Current execution boundary

The existing EA is telemetry-only. It refuses non-DEMO accounts and has no command polling, parsing or broker order calls. Server-side command claiming currently allows START_BOT / STOP_BOT only; order commands remain unclaimable. The website controls remain disabled, production remains untouched, and REAL remains locked.

This audit is a blocker record, not evidence of parser implementation, MetaEditor compilation, or broker execution.
