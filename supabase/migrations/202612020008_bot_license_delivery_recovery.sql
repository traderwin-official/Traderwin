-- Recoverable leases for standalone bot license email delivery.
-- A worker crash must not strand an outbox row permanently in SENDING.
alter table public.bot_license_delivery_outbox
  add column if not exists sending_started_at timestamptz;

create index if not exists bot_license_delivery_stale_claim_idx
  on public.bot_license_delivery_outbox(sending_started_at)
  where status='SENDING';
