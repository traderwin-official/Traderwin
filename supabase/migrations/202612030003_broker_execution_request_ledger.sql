-- Durable idempotency ledger for provider order mutations.
create table if not exists public.broker_execution_requests (
  id uuid primary key default gen_random_uuid(),
  provider_id text not null check (provider_id ~ '^[a-z0-9][a-z0-9._-]{1,79}$'),
  api_product text not null check (length(trim(api_product)) between 2 and 120),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_ref text not null check (length(trim(account_ref)) between 1 and 160),
  account_mode text not null check (account_mode in ('DEMO','REAL')),
  capability text not null check (capability in ('PLACE_MARKET_ORDER','PLACE_LIMIT_ORDER','MODIFY_POSITION','CANCEL_ORDER','CLOSE_POSITION')),
  request_id text not null check (length(request_id) between 1 and 128),
  idempotency_key text not null check (length(idempotency_key) between 16 and 128),
  request_sha256 text not null check (request_sha256 ~ '^[0-9a-f]{64}$'),
  state text not null default 'DISPATCHING'
    check (state in ('DISPATCHING','SUBMITTED','REJECTED','UNKNOWN','RECONCILED')),
  provider_order_id text,
  provider_deal_id text,
  provider_status text,
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(provider_id,api_product,account_ref,idempotency_key),
  unique(provider_id,api_product,account_ref,request_id)
);
comment on table public.broker_execution_requests is
  'Durable broker order idempotency ledger. A prior DISPATCHING/UNKNOWN request is never automatically resubmitted; reconcile with broker evidence first.';
alter table public.broker_execution_requests enable row level security;
revoke all on public.broker_execution_requests from public,anon,authenticated;
grant select,insert,update on public.broker_execution_requests to service_role;
