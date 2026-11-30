# Young Tiger Prop Desk

A separate Young Tiger project for organising evaluation and funded accounts across multiple prop firms. This first slice is a static, local-only planning workspace. It is deliberately not a broker terminal and submits no orders.

## Included
- Firm-neutral account setup records for any prop firm.
- MT4, MT5, official API and FIX transport labels; a label is not a live connection.
- Per-account rule profiles with explicit loss basis and firm permissions.
- Local pre-trade risk simulation for drawdown, open risk, position caps, EAs, scalping, news and weekend restrictions.
- Unit tests for the policy evaluator.

## Local development
Run `npm test` from this directory. Serve the directory as static files (for example `npx serve .`) to preview the interface.

## Next integration gates
1. Supabase Auth and user-scoped persistent records with RLS.
2. Verified firm/program rule catalogue with source URL, revision date and manual review. Never assume that one firm's rules apply to another.
3. Connect each broker account through the existing trusted Young Tiger broker adapter service; keep credentials server-side and isolated by account.
4. Implement authenticated account discovery, read-only equity/positions and heartbeat first.
5. Bind the policy engine to the server-side order preflight and enforce a fresh account snapshot before every order.
6. Only add execution when the firm, broker and platform terms expressly allow it, after DEMO lifecycle tests and explicit user authorization.
7. Track challenge target, minimum days, consistency, payout eligibility and rule violations using each exact program's versioned specification.

## Safety
- Never collect broker passwords or API secrets in browser forms or localStorage.
- Local profile values are user-entered and unverified; the simulator's green result is not a live trade approval.
- Funded account execution remains disabled until the full trusted server path and written rule verification are in place.
- No profit, funded account or payout is promised.

## Broker connection request contract
`lib/connection-contract.js` validates only non-secret firm/program/account metadata. It rejects passwords, API keys, tokens and secrets supplied by a browser. A request starts as `REQUESTED` with execution disabled. Server-side adapters must keep credentials in secret storage and prove adapter identity, account identity, current firm terms and a passing DEMO lifecycle before any execution is considered. REAL accounts additionally require explicit live authorization. This contract is a gate specification, not a deployed broker integration.
\n- A user-scoped payout journal schema and payout accounting utilities that keep paid amounts separate from requested/approved amounts.\n