-- Durable idempotency ledger for provider order mutations.
create table if not exists public.broker_execution_requests (
  id uuid primary key default gen_random_uuid(),
  provider_id text not null check (provider_id ~ '^[a-z0-9][a-z0-9._-]{1,79}$'),
  api_product text not null check (length(trim(api_product)) between 2 and 120),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_ref text not null check (length(trim(account_ref)) between 1 and 160),
  account_mode text not null check (account_mode in ('DEMO','REAL')),
  capability text not null check (capability in (
    'PLACE_MARKET_ORDER','PLACE_LIMIT_ORDER','PLACE_STOP_ORDER','PLACE_STOP_LIMIT_ORDER',
    'MODIFY_POSITION','CANCEL_ORDER','CLOSE_POSITION'
  )),
  request_id text not null check (length(request_id) between 1 and 128),
  idempotency_key text not null check (length(idempotency_key) between 16 and 128),
  request_sha256 text not null check (request_sha256 ~ '^[0-9a-f]{64}
    check (state in ('DISPATCHING','SUBMITTED','REJECTED','UNKNOWN','RECONCILED')),
  provider_order_id text,
  provider_deal_id text,
  provider_status text,
  reconciliation_evidence_sha256 text,
  reconciled_at timestamptz,
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(provider_id,api_product,account_ref,idempotency_key),
  unique(provider_id,api_product,account_ref,request_id),
  check (
    state <> 'RECONCILED' or (
      reconciliation_evidence_sha256 is not null
      and reconciliation_evidence_sha256 ~ '^[0-9a-f]{64}$'
      and reconciled_at is not null
      and provider_status is not null
      and provider_status in ('FILLED','PARTIALLY_FILLED','CANCELLED','EXPIRED','CLOSED','REJECTED')
    )
  )
);
comment on table public.broker_execution_requests is
  'Durable broker order idempotency ledger. A prior DISPATCHING/UNKNOWN request is never automatically resubmitted; reconcile with broker evidence first.';
alter table public.broker_execution_requests enable row level security;
revoke all on public.broker_execution_requests from public,anon,authenticated;
grant select,insert,update on public.broker_execution_requests to service_role;

create or replace function public.guard_broker_execution_request_update()
returns trigger
language plpgsql
security definer
set search_path=public,pg_temp
as $$
begin
  if row(new.provider_id,new.api_product,new.user_id,new.account_ref,new.account_mode,
         new.capability,new.request_id,new.idempotency_key,new.request_sha256,new.request_payload)
     is distinct from
     row(old.provider_id,old.api_product,old.user_id,old.account_ref,old.account_mode,
         old.capability,old.request_id,old.idempotency_key,old.request_sha256,old.request_payload) then
    raise exception 'Broker execution request identity is immutable';
  end if;

  if old.state='DISPATCHING' and new.state not in ('DISPATCHING','SUBMITTED','REJECTED','UNKNOWN','RECONCILED') then
    raise exception 'Invalid broker execution state transition';
  elsif old.state in ('SUBMITTED','REJECTED','UNKNOWN') and new.state not in (old.state,'RECONCILED') then
    raise exception 'Broker execution state cannot be downgraded or resubmitted';
  elsif old.state='RECONCILED' and new.state<>'RECONCILED' then
    raise exception 'Reconciled broker execution state is final';
  end if;

  if new.state='RECONCILED' and (
    new.reconciliation_evidence_sha256 is null
    or new.reconciled_at is null
    or new.provider_status is null
    or new.provider_status not in ('FILLED','PARTIALLY_FILLED','CANCELLED','EXPIRED','CLOSED','REJECTED')
  ) then
    raise exception 'Broker reconciliation requires verified provider evidence';
  end if;

  new.updated_at:=greatest(coalesce(new.updated_at,now()),old.updated_at);
  return new;
end;
$$;

drop trigger if exists broker_execution_request_update_guard on public.broker_execution_requests;
create trigger broker_execution_request_update_guard
  before update on public.broker_execution_requests
  for each row execute function public.guard_broker_execution_request_update();
),
  request_payload jsonb not null check (jsonb_typeof(request_payload) = 'object'),
  state text not null default 'DISPATCHING'
    check (state in ('DISPATCHING','SUBMITTED','REJECTED','UNKNOWN','RECONCILED')),
  provider_order_id text,
  provider_deal_id text,
  provider_status text,
  reconciliation_evidence_sha256 text,
  reconciled_at timestamptz,
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(provider_id,api_product,account_ref,idempotency_key),
  unique(provider_id,api_product,account_ref,request_id),
  check (
    state <> 'RECONCILED' or (
      reconciliation_evidence_sha256 is not null
      and reconciliation_evidence_sha256 ~ '^[0-9a-f]{64}$'
      and reconciled_at is not null
      and provider_status is not null
      and provider_status in ('FILLED','PARTIALLY_FILLED','CANCELLED','EXPIRED','CLOSED','REJECTED')
    )
  )
);
comment on table public.broker_execution_requests is
  'Durable broker order idempotency ledger. A prior DISPATCHING/UNKNOWN request is never automatically resubmitted; reconcile with broker evidence first.';
alter table public.broker_execution_requests enable row level security;
revoke all on public.broker_execution_requests from public,anon,authenticated;
grant select,insert,update on public.broker_execution_requests to service_role;

create or replace function public.guard_broker_execution_request_update()
returns trigger
language plpgsql
security definer
set search_path=public,pg_temp
as $$
begin
  if row(new.provider_id,new.api_product,new.user_id,new.account_ref,new.account_mode,
         new.capability,new.request_id,new.idempotency_key,new.request_sha256)
     is distinct from
     row(old.provider_id,old.api_product,old.user_id,old.account_ref,old.account_mode,
         old.capability,old.request_id,old.idempotency_key,old.request_sha256) then
    raise exception 'Broker execution request identity is immutable';
  end if;

  if old.state='DISPATCHING' and new.state not in ('DISPATCHING','SUBMITTED','REJECTED','UNKNOWN') then
    raise exception 'Invalid broker execution state transition';
  elsif old.state in ('SUBMITTED','REJECTED','UNKNOWN') and new.state not in (old.state,'RECONCILED') then
    raise exception 'Broker execution state cannot be downgraded or resubmitted';
  elsif old.state='RECONCILED' and new.state<>'RECONCILED' then
    raise exception 'Reconciled broker execution state is final';
  end if;

  if new.state='RECONCILED' and (
    new.reconciliation_evidence_sha256 is null
    or new.reconciled_at is null
    or new.provider_status is null
    or new.provider_status not in ('FILLED','PARTIALLY_FILLED','CANCELLED','EXPIRED','CLOSED','REJECTED')
  ) then
    raise exception 'Broker reconciliation requires verified provider evidence';
  end if;

  new.updated_at:=greatest(coalesce(new.updated_at,now()),old.updated_at);
  return new;
end;
$$;

drop trigger if exists broker_execution_request_update_guard on public.broker_execution_requests;
create trigger broker_execution_request_update_guard
  before update on public.broker_execution_requests
  for each row execute function public.guard_broker_execution_request_update();
