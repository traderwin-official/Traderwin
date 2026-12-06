# Young Tiger FX — broker-neutral adapter architecture

## Product requirement

Young Tiger FX should be able to integrate with any broker that permits the intended third-party connection and automated-trading activity. "Any broker" means an extensible adapter framework with broker-specific implementations and approval checks; it does not mean bypassing broker restrictions or pretending one protocol works for every provider.

A broker is eligible only when all of the following are true:
- The broker offers an official, documented API, SDK, FIX session, OAuth flow, or terminal integration path for the required capability.
- Its current terms, API policy, customer agreement and relevant jurisdiction permit this product's intended use, including automated trading and any commercial/third-party use where applicable.
- The user's account type, region, instruments and requested order operations are eligible.
- Credentials/scopes are issued by the broker or user through an approved authorization flow. Never ask for a broker master/investor password in ChatGPT or store plaintext broker credentials.
- The adapter passes provider-specific certification, security, DEMO lifecycle and operational tests.

If permission is unclear, expired, withdrawn or contradicted by the broker, the adapter remains BLOCKED. No scraping, private browser-session automation, undocumented endpoints, credential sharing, rate-limit evasion or other circumvention is permitted.

## Adapter boundary

Keep strategy and risk logic independent from broker protocols. A provider adapter translates the normalized platform contract into the provider's documented API and normalizes the provider's responses back into platform events.

Required adapter operations are capability-scoped and may be absent:
- `discoverCapabilities`: report supported account modes, instruments, order types, time-in-force, quote types, position model, modify/cancel/close support and documented limits.
- `authorize` / `refreshAuthorization` / `revokeAuthorization`: least-privilege provider authorization and lifecycle.
- `getAccount` / `getPositions` / `getOrders`: reconcile authoritative account and broker state.
- `getQuote` / `getInstrumentSpecification`: timestamped bid/ask, tick size/value, contract size, volume step/min/max, trading sessions, margin and stop/freeze constraints where supplied.
- `placeOrder`, `modifyPosition`, `cancelOrder`, `closePosition`: only where the broker explicitly supports and permits the operation.
- `normalizeError`: map provider errors without hiding permission, market, margin, rate-limit or execution failures.

Do not require every adapter to implement every method. The capability registry must explicitly advertise each operation and the execution service must reject unsupported operations before contacting the provider.

## Provider-neutral execution contract

Normalized requests must include:
- Internal user, broker connection and account references; DEMO/REAL mode; instrument identity and provider symbol mapping.
- Canonical order capabilities for market, limit, stop and stop-limit entries; adapters advertise only the order types their official provider interface and account permit.
- Unique idempotency key, client order reference, command expiry and strategy/risk decision reference.
- Side, order type, volume, price constraints, SL/TP and time-in-force where supported.
- Quote timestamp, instrument-specification version and expected account state.

Normalized responses/events must preserve:
- Provider order/deal/position identifiers and exact account/instrument identity.
- Accepted/rejected/partial/filled/cancelled/expired state, executed quantity, average fill, fees and timestamps.
- Raw provider error code plus a sanitized normalized reason.
- Reconciliation evidence sufficient to distinguish an HTTP/API acknowledgement from a real broker-side fill.

A successful HTTP response is not proof of a fill. Never mark an order APPLIED until broker-side evidence confirms the requested lifecycle state. Retries must reuse the same idempotency key and reconcile before resubmission.

## Broker approval registry

Maintain server-only approval records per provider, API product, jurisdiction and capability. At minimum record:
- Provider identity and official documentation/terms URLs with review date and document/version hash where available.
- Integration method and approved API scopes.
- Approved account modes, jurisdictions, instruments, order operations and rate limits.
- Whether third-party commercial bot usage is expressly allowed, prohibited or still under review.
- Evidence owner, reviewer, approval state, expiry/review date and reason for any block.
- Adapter release/version and completed DEMO/security/certification test evidence.

Approval states are DENIED, REVIEW_REQUIRED, DEMO_ONLY and APPROVED. Missing, stale or ambiguous approval data is REVIEW_REQUIRED and cannot authorize execution. DEMO_ONLY never implies REAL permission. Approval changes must be audited and must not be writable by browser clients.

## Adapter onboarding workflow

1. Identify the broker's legal entity, API product, target user jurisdictions and intended Young Tiger feature.
2. Read current official API documentation, API terms, customer agreement and automation/commercial-use rules. Obtain written broker confirmation where terms do not clearly cover third-party automation.
3. Record provider-specific capability and permission matrix. Mark unsupported features unavailable rather than emulating them.
4. Build an isolated adapter using official endpoints/SDKs only; validate TLS, authorization, scopes, secret handling, rate limits and provider error mapping.
5. Complete DEMO tests for authorization, quote/specification accuracy, order create/modify/cancel/close, partial fills, rejections, timeouts, duplicate retries, reconnects and full reconciliation.
6. Complete independent security and operational review, monitoring, kill-switch and disaster-recovery checks.
7. Enable only the exact approved capabilities and account modes. Re-review on terms/API changes, new regions, new products or permission withdrawal.

## Current platform constraints

- Deriv: OAuth/account verification foundation exists; this is not evidence of a complete order adapter or permission for every account/product/region.
- MetaTrader 5: the terminal bridge currently provides DEMO pairing/telemetry foundations only. The EA does not yet poll and execute the full command protocol, reconcile broker orders or apply stop modifications. No broker's MT5 server is automatically approved just because it exposes an MT5 terminal.
- REST/official WebSocket/FIX: future provider-specific adapters; each requires its own official documentation, authorization and certification.
- Browser-only/manual brokers: unsupported unless the broker publishes and permits an official automation interface.

## Non-negotiable execution gates

- DEMO and REAL authorization, credentials, queues, records and positions remain isolated.
- REAL remains disabled until separate broker/legal approval, user authorization and explicit Young Tiger release approval.
- A broker connection never overrides instrument approval, risk limits, daily-loss controls, position caps, stale-price checks, emergency stop or user revocation.
- Missing permission, capability, quote, instrument specification, margin data or broker confirmation fails closed.
- Never advertise "all brokers supported" or "regulator approved". The accurate product statement is: "Designed for extensible integration with brokers that provide and permit a supported API or terminal connection; availability is verified broker by broker."

## Implemented approval foundation

The server-only approval registry is introduced by `supabase/migrations/202612030002_broker_provider_approval_registry.sql`. It stores one record per provider, API product and jurisdiction, including documented integration method, reviewed evidence hash, review/expiry dates, automation permissions, account modes and per-operation allowlists. Changes are recorded in an append-only audit table. Browser roles receive no table access.

`lib/broker-adapter-registry.js` normalizes persisted rows and evaluates the exact capability requested by server code. A broker approval is not a user account authorization: REAL additionally requires a separate user authorization and a separate platform release gate. Both default to false. This registry is an approval foundation, not a completed broker adapter or a claim that any broker is currently executable.

## Execution adapter implementation contract

`lib/broker-execution-adapter-contract.js` validates provider adapters before trusted server registration. Every adapter must identify its provider, API product, integration method and semantic version, and implement authorization plus provider-error normalization. It advertises only the operations it actually implements; quote, account, order and position methods are capability-scoped, not mandatory for every broker. A capability without its required method invalidates the adapter. This keeps strategy/risk code independent of provider-specific protocols without pretending that unsupported broker features exist.

## Provider-specific policy notes reviewed on 2026-12-03

### Deriv API

Deriv's current API User Terms (version R26|03, last updated 2026-11-16) grant a limited, revocable licence to build and support an application and allow customers to use the integration, subject to the terms. They prohibit sublicensing and require compliance with API limits. Most importantly for this platform, API-derived content/feed data must not be stored; caching is permitted for up to 24 hours. This is why the DEMO scalping quote and signal cache now has explicit 24-hour expiry, read-time expiry filters, and scheduled deletion. Do not persist Deriv API market data in long-term analytics or training stores without a separately documented permission basis. Re-check the live terms and obtain broker confirmation before expanding to a new Deriv API product or commercial use case.

Official references:
- [Deriv API User Terms](https://deriv.com/terms-and-conditions/api-users)
- [Deriv API overview](https://developers.deriv.com/docs/intro/api-overview/)
- [Deriv trading operations](https://developers.deriv.com/docs/trading/)

Deriv's current WebSocket trading-operation documentation describes proposals, buy/sell and contract management for its options product. Do not treat that as a universal FX/CFD execution API or as a substitute for the separate Deriv MT5 terminal adapter.

### MetaTrader 5 account-level permission

A terminal-side MT5 adapter must check terminal permission, EA permission and broker-server account permission before any automated order operation. In MQL5 these include `TERMINAL_TRADE_ALLOWED`, `MQL_TRADE_ALLOWED`, `ACCOUNT_TRADE_EXPERT`, and `ACCOUNT_TRADE_ALLOWED`; server-side account restrictions must fail closed. The user/terminal must not be encouraged to bypass a broker's disabled permission.

Official reference: [MQL5 Trade Permission](https://www.mql5.com/en/docs/runtime/tradepermission)

## Implemented server-side enforcement primitives

The development branch now includes:
- `broker_provider_approvals`: service-role-only approval records scoped by provider, API product and jurisdiction, with RLS and an audit trigger.
- `evaluateBrokerCapability`: fail-closed checks for permission evidence, expiry, automation permission, account mode, jurisdiction, instrument, order type and operation.
- `createBrokerApprovalLoader`: exact-scope Supabase lookup for use with a server-side service-role client. Missing records return no approval; database errors fail the request.
- `createApprovedBrokerAdapter`: a server-only dispatcher that checks the stored approval on every capability invocation and refuses missing, mismatched or unsupported approvals before calling the provider adapter.

These are enforcement primitives, not a completed live broker integration. They are not yet wired to an actual provider execution endpoint, and no adapter is certified by merely implementing the contract. Each provider still requires a documented adapter, official permission review, DEMO execution and reconciliation tests, and separate release approval.

## Durable mutation idempotency

The normalized request validator in `lib/broker-execution-request.js` requires a user/account-bound request ID, idempotency key, short expiry, capability match, and (for order placement) side, volume, strategy-decision reference, stop loss and take profit. The approval dispatcher checks the exact submitted instrument and order type, passes one immutable normalized request to the provider adapter, and keeps REAL blocked unless both the platform release gate and user authorization gate independently approve it.

`lib/broker-execution-ledger.js` reserves each broker mutation in the service-role-only `broker_execution_requests` table before calling the approval-enforced adapter. A duplicate key returns the prior state without resubmitting. A timeout or ambiguous result is recorded as UNKNOWN and must be reconciled against broker-side evidence before any further action. Database constraints and a transition trigger prevent downgrading or resubmitting an existing request. RECONCILED requires a provider-status value, reconciliation timestamp and SHA-256 evidence fingerprint. A provider acknowledgement is recorded as SUBMITTED, never as a confirmed fill.
