# TIGER SCHEME AI BOT — Standalone Sales

## Customer journey
- Public storefront: `/bot-shop.html`. A buyer does not need a Traderwin member account.
- MT5 is the primary standalone product; Deriv listings remain inactive until their product is built and tested.
- Buyer enters name, email and Kenyan M-Pesa phone, selects a published package, and receives an STK Push prompt.
- The customer enters their M-Pesa PIN. The browser only displays progress; it cannot mark an order paid.
- Safaricom sends the STK callback to `/api/payments/mpesa/bot-shop-callback`.
- The server checks the callback, matches checkout ID, amount and phone to the pending order, and queries Daraja for the checkout result.
- A database RPC atomically records the receipt and fulfils the order. New purchases create one license hash and encrypted one-time email-delivery payload; duplicate callbacks cannot issue a second license.
- Monthly renewal requires the original license key and the original purchase email. After Daraja confirms payment, the RPC extends the same license by 30 days from the later of its current expiry or the payment time. It preserves the existing key and MT5 account binding, records one renewal event per paid order, and does not issue a replacement key.
- A Resend email sends the raw license key to the buyer. The raw key is encrypted in a retry outbox until delivery succeeds, then the encrypted payload is cleared.
- `/api/cron/bot-license-delivery` retries pending email deliveries. Configure a Supabase Cron/pg_net job to POST this endpoint every 5 minutes with `Authorization: Bearer <CRON_SECRET>`.
- The private `/admin-bot-sales.html` page is read-only and shows order, M-Pesa receipt and email-delivery status.

## Required Supabase migrations
Apply in order, after reviewing the project schema:
1. `202611120017_standalone_bot_sales.sql`
2. `202611120018_bot_auto_mpesa_fulfillment.sql`

Migration 018 adds Daraja checkout identifiers, payment verification fields, an encrypted delivery outbox, product naming and the atomic `fulfill_standalone_bot_order` database function. Migration 110001 adds an account-bound, replay-safe monthly renewal path; it replaces the prior RPC signature and must be applied only after the preceding standalone sales migrations.

## Vercel server-side environment variables
Set these only in Vercel project Environment Variables. Never place them in browser code or send secrets in chat.

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `DARAJA_ENV`: `sandbox` for testing; `production` only after Safaricom approval.
- `DARAJA_CONSUMER_KEY`
- `DARAJA_CONSUMER_SECRET`
- `DARAJA_SHORTCODE`
- `DARAJA_PASSKEY`
- `DARAJA_CALLBACK_URL`: exact HTTPS URL ending `/api/payments/mpesa/bot-shop-callback`.
- `BOT_LICENSE_ENCRYPTION_KEY`: 64 hexadecimal characters (32 random bytes). Generate securely; do not reuse a password.
- `RESEND_API_KEY`
- `BOT_LICENSE_FROM_EMAIL`: a sender address/domain verified with Resend.
- `CRON_SECRET`: a long random secret used by the scheduled retry endpoint.
- `TRADERWIN_LICENSE_ADMIN_TOKEN`: separate long random secret for the private sales monitor.

The existing storefront creates STK Push requests using these `DARAJA_*` names. Confirm shortcode type, transaction type and Daraja production approval with Safaricom before switching to production.

## M-Pesa payment method
- STK Push is the first automated route: the buyer approves the payment on their phone and Daraja sends a checkout callback.
- Direct customer-initiated Paybill/Till payments need a separate C2B confirmation callback registered with Safaricom. Do not treat an SMS, screenshot or a typed receipt number as proof of payment.
- Callback processing is idempotent. The receipt number is unique, amount and payer phone are matched, and the STK checkout is queried with Daraja before license issuance.
- If any verification is inconclusive, the order is moved to `PAYMENT_REVIEW`; no license is issued automatically until it is reconciled.

## Product and license rules
- MT5 product names are `TIGER SCHEME AI BOT — MT5 Lifetime` and `TIGER SCHEME AI BOT — MT5 Monthly`.
- Lifetime licenses have no expiry. Monthly licenses run for 30 days. The renewal path is now implemented in source and covered by a disposable-PostgreSQL integration test; it has not been applied to either Supabase project or verified with live Daraja credentials.
- First MT5 activation binds to the customer's exact MT5 login and broker server. The `TigerSchemeAI.mq5` source calls the activation endpoint on startup and re-verifies the binding periodically. The current source has compiled successfully in CI (MetaEditor: 0 errors, 0 warnings); this compile is not broker acceptance or customer-release approval.
- Do not activate a product or publish a price until the compiled `.ex5` bot, download delivery, product support terms and demo-account testing are complete.
- Never request or store an MT5 master password. Never publish the raw license key or the encryption key.
- The current license verification API records an MT5 login/server binding but does not authenticate broker ownership by itself.

## Not yet production-ready
- Safaricom Daraja credentials, shortcode, callback registration and production approval have not been supplied/configured.
- Resend account, verified sender domain and delivery credentials have not been configured.
- Supabase migrations have not been confirmed as applied. The new monthly-renewal migration is only in the development PR and has not changed either live Supabase project.
- Scheduled retry job has not been configured.
- The standalone `TigerSchemeAI.mq5` source and in-EA license verification call exist, and the current CI MetaEditor compile passed with 0 errors and 0 warnings. The compiled `.ex5` still needs a controlled customer-download/package workflow, and the bot must pass broker-connected DEMO acceptance before customer release.
- In MT5, the customer must explicitly allow the HTTPS license API host in Tools → Options → Expert Advisors before attaching the EA.
- The current EA uses native MT5 trade requests and is DEMO-only. Its decision request now uses the shared server-side scalping decision and market-intelligence gate, including external news/calendar vetoes; if required evidence is missing, stale or incomplete, new entries are blocked. This is source-level integration, not proof of live provider availability or broker acceptance. Do not distribute it for unattended use until the documented acceptance gate is passed.
- No live customer payments should be accepted until sandbox tests and a small controlled production verification are completed.
