-- Durable cumulative MT5 DEMO partial-fill reconciliation.
create or replace function public.text_array_has_unique_values(p_values text[])
returns boolean language sql immutable set search_path=public,pg_temp as $function$
  select cardinality(p_values) = count(distinct item)
    and coalesce(bool_and(item ~ '^[0-9]{1,20}$'),true)
  from unnest(p_values) as item;
$function$;

alter table public.broker_execution_requests
  drop constraint if exists broker_execution_requests_state_check;

alter table public.broker_execution_requests
  add constraint broker_execution_requests_state_check
  check (state in ('DISPATCHING','SUBMITTED','PARTIALLY_RECONCILED','REJECTED','UNKNOWN','RECONCILED'));

alter table public.broker_execution_requests
  add column if not exists cumulative_filled_volume numeric not null default 0
    check (cumulative_filled_volume >= 0),
  add column if not exists cumulative_fill_value numeric not null default 0
    check (cumulative_fill_value >= 0),
  add column if not exists cumulative_deal_tickets text[] not null default '{}',
  add column if not exists partial_reconciliation_evidence_sha256 text,
  add column if not exists partial_reconciled_at timestamptz;

alter table public.broker_execution_requests
  add constraint broker_execution_requests_cumulative_deals_unique
  check (public.text_array_has_unique_values(cumulative_deal_tickets));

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

  if old.state='RECONCILED' then
    if new.state<>'RECONCILED' then
      raise exception 'Reconciled broker execution state is final';
    end if;
    if row(new.provider_order_id,new.provider_deal_id,new.provider_status,
           new.reconciliation_evidence_sha256,new.reconciled_at,
           new.cumulative_filled_volume,new.cumulative_fill_value,new.cumulative_deal_tickets,
           new.partial_reconciliation_evidence_sha256,new.partial_reconciled_at)
       is distinct from
       row(old.provider_order_id,old.provider_deal_id,old.provider_status,
           old.reconciliation_evidence_sha256,old.reconciled_at,
           old.cumulative_filled_volume,old.cumulative_fill_value,old.cumulative_deal_tickets,
           old.partial_reconciliation_evidence_sha256,old.partial_reconciled_at) then
      raise exception 'Reconciled broker evidence is immutable';
    end if;
  elsif old.state='PARTIALLY_RECONCILED' then
    if new.state not in ('PARTIALLY_RECONCILED','RECONCILED') then
      raise exception 'Partial broker execution state cannot be downgraded';
    end if;
  elsif old.state in ('SUBMITTED','UNKNOWN') then
    if new.state not in (old.state,'PARTIALLY_RECONCILED','RECONCILED') then
      raise exception 'Broker execution state cannot be downgraded or resubmitted';
    end if;
  elsif old.state='DISPATCHING' then
    if new.state not in ('DISPATCHING','SUBMITTED','REJECTED','UNKNOWN','PARTIALLY_RECONCILED','RECONCILED') then
      raise exception 'Invalid broker execution state transition';
    end if;
  elsif old.state='REJECTED' and new.state<>'REJECTED' then
    raise exception 'Rejected broker execution state is final';
  end if;

  if new.cumulative_filled_volume < old.cumulative_filled_volume
     or new.cumulative_fill_value < old.cumulative_fill_value
     or (old.partial_reconciled_at is not null and new.state='PARTIALLY_RECONCILED'
         and new.partial_reconciled_at < old.partial_reconciled_at)
     or not (new.cumulative_deal_tickets @> old.cumulative_deal_tickets) then
    raise exception 'Cumulative broker fill evidence cannot move backwards';
  end if;

  if old.state='PARTIALLY_RECONCILED' and (
    (new.state='RECONCILED' and
      row(new.partial_reconciliation_evidence_sha256,new.partial_reconciled_at)
      is distinct from row(old.partial_reconciliation_evidence_sha256,old.partial_reconciled_at))
    or
    (new.state='PARTIALLY_RECONCILED'
      and row(new.cumulative_filled_volume,new.cumulative_fill_value,new.cumulative_deal_tickets)
          is not distinct from row(old.cumulative_filled_volume,old.cumulative_fill_value,old.cumulative_deal_tickets)
      and row(new.partial_reconciliation_evidence_sha256,new.partial_reconciled_at)
          is distinct from row(old.partial_reconciliation_evidence_sha256,old.partial_reconciled_at))
  ) then
    raise exception 'Partial reconciliation evidence cannot change without new cumulative fills';
  end if;

  if new.state='PARTIALLY_RECONCILED' and (
    new.cumulative_filled_volume <= 0
    or new.cumulative_fill_value <= 0
    or cardinality(new.cumulative_deal_tickets) = 0
    or new.provider_order_id is null
    or new.provider_deal_id is null
    or new.provider_status is distinct from 'PARTIALLY_FILLED'
    or new.partial_reconciliation_evidence_sha256 is null
    or new.partial_reconciliation_evidence_sha256 !~ '^[0-9a-f]{64}$'
    or new.partial_reconciled_at is null
  ) then
    raise exception 'Partial reconciliation requires cumulative verified broker evidence';
  end if;

  if new.state='RECONCILED' and (
    new.reconciliation_evidence_sha256 is null
    or new.reconciliation_evidence_sha256 !~ '^[0-9a-f]{64}$'
    or new.reconciled_at is null
    or new.provider_status is null
    or new.provider_status not in ('FILLED','PARTIALLY_FILLED','CANCELLED','EXPIRED','CLOSED','REJECTED')
    or new.cumulative_filled_volume <= 0
    or new.cumulative_fill_value <= 0
    or new.provider_order_id is null
    or new.provider_deal_id is null
    or cardinality(new.cumulative_deal_tickets) = 0
  ) then
    raise exception 'Broker reconciliation requires verified cumulative provider evidence';
  end if;

  new.updated_at:=greatest(coalesce(new.updated_at,now()),old.updated_at);
  return new;
end;
$$;

comment on column public.broker_execution_requests.cumulative_filled_volume is
  'Monotonic broker-confirmed cumulative MT5 DEMO fill volume for this immutable order request.';
comment on column public.broker_execution_requests.cumulative_deal_tickets is
  'Unique cumulative MT5 deal tickets already corroborated against broker snapshots; never blindly retried.';
),true)
  from unnest(p_values) as item;
$function$;

alter table public.broker_execution_requests
  drop constraint if exists broker_execution_requests_state_check;

alter table public.broker_execution_requests
  add constraint broker_execution_requests_state_check
  check (state in ('DISPATCHING','SUBMITTED','PARTIALLY_RECONCILED','REJECTED','UNKNOWN','RECONCILED'));

alter table public.broker_execution_requests
  add column if not exists cumulative_filled_volume numeric not null default 0
    check (cumulative_filled_volume >= 0),
  add column if not exists cumulative_fill_value numeric not null default 0
    check (cumulative_fill_value >= 0),
  add column if not exists cumulative_deal_tickets text[] not null default '{}',
  add column if not exists partial_reconciliation_evidence_sha256 text,
  add column if not exists partial_reconciled_at timestamptz;

alter table public.broker_execution_requests
  add constraint broker_execution_requests_cumulative_deals_unique
  check (public.text_array_has_unique_values(cumulative_deal_tickets));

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

  if old.state='RECONCILED' then
    if new.state<>'RECONCILED' then
      raise exception 'Reconciled broker execution state is final';
    end if;
    if row(new.provider_order_id,new.provider_deal_id,new.provider_status,
           new.reconciliation_evidence_sha256,new.reconciled_at,
           new.cumulative_filled_volume,new.cumulative_fill_value,new.cumulative_deal_tickets,
           new.partial_reconciliation_evidence_sha256,new.partial_reconciled_at)
       is distinct from
       row(old.provider_order_id,old.provider_deal_id,old.provider_status,
           old.reconciliation_evidence_sha256,old.reconciled_at,
           old.cumulative_filled_volume,old.cumulative_fill_value,old.cumulative_deal_tickets,
           old.partial_reconciliation_evidence_sha256,old.partial_reconciled_at) then
      raise exception 'Reconciled broker evidence is immutable';
    end if;
  elsif old.state='PARTIALLY_RECONCILED' then
    if new.state not in ('PARTIALLY_RECONCILED','RECONCILED') then
      raise exception 'Partial broker execution state cannot be downgraded';
    end if;
  elsif old.state in ('SUBMITTED','UNKNOWN') then
    if new.state not in (old.state,'PARTIALLY_RECONCILED','RECONCILED') then
      raise exception 'Broker execution state cannot be downgraded or resubmitted';
    end if;
  elsif old.state='DISPATCHING' then
    if new.state not in ('DISPATCHING','SUBMITTED','REJECTED','UNKNOWN','PARTIALLY_RECONCILED','RECONCILED') then
      raise exception 'Invalid broker execution state transition';
    end if;
  elsif old.state='REJECTED' and new.state<>'REJECTED' then
    raise exception 'Rejected broker execution state is final';
  end if;

  if new.cumulative_filled_volume < old.cumulative_filled_volume
     or new.cumulative_fill_value < old.cumulative_fill_value
     or not (new.cumulative_deal_tickets @> old.cumulative_deal_tickets) then
    raise exception 'Cumulative broker fill evidence cannot move backwards';
  end if;

  if new.state='PARTIALLY_RECONCILED' and (
    new.cumulative_filled_volume <= 0
    or new.cumulative_fill_value <= 0
    or cardinality(new.cumulative_deal_tickets) = 0
    or new.partial_reconciliation_evidence_sha256 is null
    or new.partial_reconciliation_evidence_sha256 !~ '^[0-9a-f]{64}$'
    or new.partial_reconciled_at is null
  ) then
    raise exception 'Partial reconciliation requires cumulative verified broker evidence';
  end if;

  if new.state='RECONCILED' and (
    new.reconciliation_evidence_sha256 is null
    or new.reconciliation_evidence_sha256 !~ '^[0-9a-f]{64}$'
    or new.reconciled_at is null
    or new.provider_status is null
    or new.provider_status not in ('FILLED','PARTIALLY_FILLED','CANCELLED','EXPIRED','CLOSED','REJECTED')
    or new.cumulative_filled_volume <= 0
    or new.cumulative_fill_value <= 0
    or cardinality(new.cumulative_deal_tickets) = 0
  ) then
    raise exception 'Broker reconciliation requires verified cumulative provider evidence';
  end if;

  new.updated_at:=greatest(coalesce(new.updated_at,now()),old.updated_at);
  return new;
end;
$$;

comment on column public.broker_execution_requests.cumulative_filled_volume is
  'Monotonic broker-confirmed cumulative MT5 DEMO fill volume for this immutable order request.';
comment on column public.broker_execution_requests.cumulative_deal_tickets is
  'Unique cumulative MT5 deal tickets already corroborated against broker snapshots; never blindly retried.';
