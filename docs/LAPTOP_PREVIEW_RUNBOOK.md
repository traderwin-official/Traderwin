# Young Tiger FX — laptop preview runbook

This runbook is for the first full browser review of the consolidated preview. Use the successful Vercel deployment URL for the current PR #90 head; do not use an older preview.

## 1. Open the consolidated preview

1. Open the current PR #90 deployment URL from Vercel.
2. Sign in with the existing Young Tiger FX account. The existing Supabase user database is retained.
3. Do not create another Supabase project or replace the account database.

## 2. Test the website DEMO

Open the dashboard and select **Trade DEMO**, or open the `#demoSimulator` section.

- Start the website DEMO session.
- Confirm the virtual balance loads.
- Inspect the approved instruments and chart/quote feed.
- Open and close a small paper position only if the interface and risk fields are clear.
- Confirm that positions and P/L are virtual and that no broker order is sent.
- Check the positions/history/portfolio controls and the separate website scalping panel.

The website DEMO is not the MT5 broker-connected page.

## 3. Test the AI Market Analyst

Open **Smart Analyst** or the `#smart-analyst` section.

- Use XAUUSD and M15 first.
- Select the desired deterministic strategy and run **Analyse Live Market**.
- Read the direction, quality score, trade-plan status and risk flags.
- Open **External Factors & Source Audit** and inspect BLS, BEA, CFTC, FOMC, Treasury, news, calendar and independent-evidence statuses.
- Expect WAIT whenever required news/calendar/independent evidence is UNKNOWN or incomplete. That is the correct fail-closed result, not a malfunction.
- AI commentary may say DISABLED because billable AI Gateway calls are intentionally not enabled without an approved budget.

Macro observations are context-only. They do not independently create a BUY/SELL signal.

## 4. MT5 page — do not attempt execution yet

`/demo.html` is the separate broker-connected MT5 DEMO page. The Start Bot control is intentionally disabled. The main Supabase project still needs the reviewed MT5 migrations, and the terminal must pass real broker DEMO acceptance before pairing or execution is enabled.

Never enter an MT5 master/investor password on the website or in ChatGPT. Pairing only needs the numeric login and exact server when the platform explicitly enables it.

## 5. What to report during the review

If something fails, type the exact on-screen message or error text. A screenshot is not required. Do not send passwords, terminal tokens, service-role keys or other secrets.

## Expected outcome

The first preview session is to verify the website DEMO and Analyst user journeys. It is not a live-trading test and does not authorize broker orders or REAL mode.
