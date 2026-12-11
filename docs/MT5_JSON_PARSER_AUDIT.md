# MT5 terminal JSON parser selection audit

Date: 2026-12-03
Scope: terminal-side command transport for the DEMO-only Young Tiger MT5 EA.

## Decision

No third-party parser has been approved for the trading EA yet. The older JAson candidate is not strict enough, the promising fast parser candidate has a non-commercial/no-LLM license incompatible with this commercial platform, and the recent StrictJson announcement does not expose enough source and licensing evidence in the inspected public page to approve redistribution.

## Candidates inspected

### 1. Legacy JAson.mqh

Repository: https://github.com/oluwadunsin/MT5-JSON
License shown by repository: MIT.

The inspected implementation is not strict enough to trust as the boundary for broker commands without a maintained, reviewed hardening fork and native MetaEditor validation:

- The number scanner accepts a broader character sequence than JSON's number grammar (including leading plus and loosely formed decimal/exponent sequences).
- The string escape scanner's default branch does not reject every invalid escape sequence.
- The string overload calls the parser but does not establish that the entire response was consumed with only legal trailing whitespace.
- Repository presence and an MIT license are not evidence of active maintenance, correctness, or MetaEditor compatibility with this EA.

### 2. JsonParserByLeo

Repository: https://forge.mql5.io/nique_372/JsonParserByLeo
The README and SPEC describe strict number/keyword/grammar validation and a suite of parser tests. However, its LICENSE explicitly applies the NL-NC (No LLM - No Commercial) license. Young Tiger FX is a commercial platform, so this candidate is not approved for use or redistribution in this project. The SPEC also documents edge cases around escaped object keys and lazy string unescaping that would need to be handled by a command-envelope wrapper even if the license were compatible.

### 3. StrictJson announcement

Reference: https://www.mql5.com/en/forum/521935
The announcement describes RFC 8259 parsing, exact numbers and UTF-8 validation. The inspected announcement did not provide enough accessible source, repository identity, or license terms to establish that the code can be safely reviewed and redistributed in this commercial repository. It remains a research lead, not an approved dependency.

### 4. CJson

Repository: https://github.com/franciscogomes2020/CJson
License: MIT.

The inspected parser is not suitable as-is for untrusted command transport. Its README demonstrates acceptance of non-standard unquoted object keys (for example, {a:123}), and its parse routine returns a character count rather than proving complete-document consumption. It is not approved without a strict wrapper/fork and adversarial parser tests.

### 5. Senails/mql5-json

Repository: https://github.com/Senails/mql5-json
Package metadata declares ISC licensing, but the parser is not suitable as-is for the command boundary:

- It does not implement exponent notation in numbers.
- It does not implement all JSON string escapes (including Unicode escapes and backspace/form-feed).
- It does not enforce full-document consumption after parsing.
- Its object/array parser does not provide the strict duplicate-key and complete grammar guarantees required here.
- The inspected parser silently omits unsupported object value tokens in some branches, so a malformed response could be misrepresented as a partial object.

The package's declared permissive license is not enough to make the parser safe. It is rejected for direct use.

## Required acceptance criteria

Before any EA command is parsed or dispatched, the chosen parser and wrapper must pass all of the following:

1. Reject malformed JSON, trailing non-whitespace bytes, duplicate object keys, invalid escapes, invalid UTF-8, invalid number forms, truncated strings/objects/arrays and unexpected token types.
2. Bound the HTTP response size, nesting depth, array lengths, string lengths and total token count before allocating large structures.
3. Require the exact protocol version, account reference, DEMO mode, command UUID, idempotency key, command type and expiry fields. Reject missing, extra or wrongly typed security-critical fields.
4. Reject a command whose account reference or mode differs from the terminal's current verified account.
5. Permit only the explicitly enabled command allowlist. The first release is control-only (START_BOT / STOP_BOT); order, close, protection and emergency commands remain rejected until their separate implementation and tests are complete.
6. Never interpret server text as MQL code, a symbol alias, a file path, or an arbitrary trade instruction.
7. Test parser behaviour with positive and negative fixtures in an automated host-side suite, then compile the exact vendored source and EA with MetaEditor and retain compiler output.
8. Confirm commercial redistribution rights before adding any third-party source to the repository.

## Safe implementation sequence

- Select a maintained parser with a compatible permissive license, or fork a parser only after a complete strictness review and legal review.
- Pin the upstream commit, preserve its license and attribution, and record the source hash.
- Add a narrow typed wrapper for the fixed command envelope; keep parsing separate from command authorization.
- Persist command ID and idempotency key before any side effect. On timeout/restart, reconcile terminal state and broker history; never blindly replay an uncertain market order.
- Keep queue/protocol feature flags off until the compiled EA passes DEMO terminal tests.

## Current execution boundary

The existing EA is telemetry-only. It refuses non-DEMO accounts and has no command polling, parsing or broker order calls. Server-side command claiming currently allows START_BOT / STOP_BOT only; order commands remain unclaimable. The website controls remain disabled, production remains untouched, and REAL remains locked.

This audit is a blocker record, not evidence of parser implementation, MetaEditor compilation, or broker execution.
