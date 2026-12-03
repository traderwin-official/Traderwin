-- Durable account guard state for broker-connected MT5 DEMO scalping.
-- A baseline is accepted only with complete broker-history coverage beginning
-- before the broker-day boundary and a server-verified evidence digest.
create table if not exists public.mt5_demo_account_guard_state (
  account_ref text not null check (account_ref ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}
  user_id uuid not null references auth.users(id) on delete cascade,
  day_key date not null,
  broker_login text not null check (broker_login ~ '^[0-9]{3,24}$'),
  broker_server text not null check (length(trim(broker_server)) between 2 and 128),
  day_start_at timestamptz not null,
  day_start_balance numeric(20,8) not null check (day_start_balance > 0),
  baseline_source text not null check (baseline_source = 'MT5_ACCOUNT_HISTORY'),
  baseline_history_complete boolean not null check (baseline_history_complete),
  baseline_history_from timestamptz not null,
  baseline_history_through timestamptz not null,
  baseline_evidence_sha256 text not null check (baseline_evidence_sha256 ~ '^[0-9a-f]{64}$'),
  peak_bot_floating_profit_usd numeric(20,8) not null default 0
    check (peak_bot_floating_profit_usd >= 0),
  last_bot_floating_profit_usd numeric(20,8) not null default 0,
  last_snapshot_at timestamptz not null,
  last_snapshot_evidence_sha256 text not null
    check (last_snapshot_evidence_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (account_ref, day_key),
  check (baseline_history_from <= day_start_at),
  check (baseline_history_through >= last_snapshot_at)
);

comment on table public.mt5_demo_account_guard_state is
  'Service-role-only MT5 DEMO daily baseline and monotonic bot floating-profit peak. Never initialize from an unverified current balance.';

alter table public.mt5_demo_account_guard_state enable row level security;
revoke all on public.mt5_demo_account_guard_state from public, anon, authenticated, service_role;
-- All writes flow through the SECURITY DEFINER RPC; no direct table access is granted.

create or replace function public.mt5_update_demo_account_guard_state(
  p_user_id uuid,
  p_account_ref text,
  p_day_key date,
  p_broker_login text,
  p_broker_server text,
  p_day_start_at timestamptz,
  p_day_start_balance numeric,
  p_baseline_source text,
  p_baseline_history_complete boolean,
  p_baseline_history_from timestamptz,
  p_baseline_history_through timestamptz,
  p_baseline_evidence_sha256 text,
  p_bot_floating_profit_usd numeric,
  p_snapshot_at timestamptz,
  p_snapshot_evidence_sha256 text
)
returns setof public.mt5_demo_account_guard_state
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.mt5_demo_account_guard_state;
begin
  if p_user_id is null or p_account_ref is null
     or p_account_ref !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}
    raise exception 'MT5_DEMO_GUARD_EVIDENCE_INVALID';
  end if;

  insert into public.mt5_demo_account_guard_state (
    account_ref,user_id,day_key,broker_login,broker_server,
    day_start_at,day_start_balance,baseline_source,baseline_history_complete,
    baseline_history_from,baseline_history_through,baseline_evidence_sha256,
    peak_bot_floating_profit_usd,last_bot_floating_profit_usd,last_snapshot_at,
    last_snapshot_evidence_sha256
  ) values (
    p_account_ref,p_user_id,p_day_key,p_broker_login,p_broker_server,
    p_day_start_at,p_day_start_balance,p_baseline_source,p_baseline_history_complete,
    p_baseline_history_from,p_baseline_history_through,p_baseline_evidence_sha256,
    greatest(0,p_bot_floating_profit_usd),p_bot_floating_profit_usd,p_snapshot_at,
    p_snapshot_evidence_sha256
  )
  on conflict (account_ref,day_key) do update set
    peak_bot_floating_profit_usd = greatest(
      public.mt5_demo_account_guard_state.peak_bot_floating_profit_usd,
      excluded.peak_bot_floating_profit_usd,
      excluded.last_bot_floating_profit_usd
    ),
    last_bot_floating_profit_usd = excluded.last_bot_floating_profit_usd,
    last_snapshot_at = excluded.last_snapshot_at,
    last_snapshot_evidence_sha256 = excluded.last_snapshot_evidence_sha256,
    updated_at = now()
  where public.mt5_demo_account_guard_state.user_id = excluded.user_id
    and public.mt5_demo_account_guard_state.broker_login = excluded.broker_login
    and public.mt5_demo_account_guard_state.broker_server = excluded.broker_server
    and public.mt5_demo_account_guard_state.day_start_at = excluded.day_start_at
    and public.mt5_demo_account_guard_state.day_start_balance = excluded.day_start_balance
    and public.mt5_demo_account_guard_state.baseline_evidence_sha256 = excluded.baseline_evidence_sha256
    and excluded.last_snapshot_at > public.mt5_demo_account_guard_state.last_snapshot_at
  returning * into v_row;

  if not found then
    select * into v_row from public.mt5_demo_account_guard_state
     where account_ref = p_account_ref and day_key = p_day_key;
    if not found then raise exception 'MT5_DEMO_GUARD_STATE_WRITE_FAILED'; end if;
    if v_row.user_id <> p_user_id or v_row.broker_login <> p_broker_login
       or v_row.broker_server <> p_broker_server
       or v_row.day_start_balance <> p_day_start_balance
       or v_row.baseline_evidence_sha256 <> p_baseline_evidence_sha256
       or v_row.day_start_at <> p_day_start_at then
      raise exception 'MT5_DEMO_GUARD_BASELINE_IMMUTABLE';
    end if;
    if p_snapshot_at <= v_row.last_snapshot_at then
      raise exception 'MT5_DEMO_GUARD_SNAPSHOT_NOT_NEWER';
    end if;
  end if;

  return next v_row;
end;
$$;

revoke all on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) from public, anon, authenticated;
grant execute on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) to service_role;
),
  user_id uuid not null references auth.users(id) on delete cascade,
  day_key date not null,
  broker_login text not null check (broker_login ~ '^[0-9]{3,24}$'),
  broker_server text not null check (length(trim(broker_server)) between 2 and 128),
  day_start_at timestamptz not null,
  day_start_balance numeric(20,8) not null check (day_start_balance > 0),
  baseline_source text not null check (baseline_source = 'MT5_ACCOUNT_HISTORY'),
  baseline_history_complete boolean not null check (baseline_history_complete),
  baseline_history_from timestamptz not null,
  baseline_history_through timestamptz not null,
  baseline_evidence_sha256 text not null check (baseline_evidence_sha256 ~ '^[0-9a-f]{64}$'),
  peak_bot_floating_profit_usd numeric(20,8) not null default 0
    check (peak_bot_floating_profit_usd >= 0),
  last_bot_floating_profit_usd numeric(20,8) not null default 0,
  last_snapshot_at timestamptz not null,
  last_snapshot_evidence_sha256 text not null
    check (last_snapshot_evidence_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (account_ref, day_key),
  check (baseline_history_from <= day_start_at),
  check (baseline_history_through >= last_snapshot_at)
);

comment on table public.mt5_demo_account_guard_state is
  'Service-role-only MT5 DEMO daily baseline and monotonic bot floating-profit peak. Never initialize from an unverified current balance.';

alter table public.mt5_demo_account_guard_state enable row level security;
revoke all on public.mt5_demo_account_guard_state from public, anon, authenticated;
grant select, insert, update on public.mt5_demo_account_guard_state to service_role;

create or replace function public.mt5_update_demo_account_guard_state(
  p_user_id uuid,
  p_account_ref uuid,
  p_day_key date,
  p_broker_login text,
  p_broker_server text,
  p_day_start_at timestamptz,
  p_day_start_balance numeric,
  p_baseline_source text,
  p_baseline_history_complete boolean,
  p_baseline_history_from timestamptz,
  p_baseline_history_through timestamptz,
  p_baseline_evidence_sha256 text,
  p_bot_floating_profit_usd numeric,
  p_snapshot_at timestamptz,
  p_snapshot_evidence_sha256 text
)
returns setof public.mt5_demo_account_guard_state
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.mt5_demo_account_guard_state;
begin
  if p_user_id is null or p_account_ref is null or p_day_key is null
     or p_broker_login !~ '^[0-9]{3,24}$'
     or p_broker_server is null or length(trim(p_broker_server)) not between 2 and 128
     or p_day_start_at is null or p_day_start_balance is null or p_day_start_balance <= 0
     or p_baseline_source <> 'MT5_ACCOUNT_HISTORY'
     or p_baseline_history_complete is distinct from true
     or p_baseline_history_from is null or p_baseline_history_from > p_day_start_at
     or p_baseline_history_through is null or p_baseline_history_through < p_snapshot_at
     or p_baseline_evidence_sha256 !~ '^[0-9a-f]{64}$'
     or p_bot_floating_profit_usd is null
     or p_snapshot_at is null or p_snapshot_at > now() + interval '1 second'
     or p_snapshot_at < now() - interval '5 seconds'
     or p_snapshot_evidence_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'MT5_DEMO_GUARD_EVIDENCE_INVALID';
  end if;

  insert into public.mt5_demo_account_guard_state (
    account_ref,user_id,day_key,broker_login,broker_server,
    day_start_at,day_start_balance,baseline_source,baseline_history_complete,
    baseline_history_from,baseline_history_through,baseline_evidence_sha256,
    peak_bot_floating_profit_usd,last_bot_floating_profit_usd,last_snapshot_at,
    last_snapshot_evidence_sha256
  ) values (
    p_account_ref,p_user_id,p_day_key,p_broker_login,p_broker_server,
    p_day_start_at,p_day_start_balance,p_baseline_source,p_baseline_history_complete,
    p_baseline_history_from,p_baseline_history_through,p_baseline_evidence_sha256,
    greatest(0,p_bot_floating_profit_usd),p_bot_floating_profit_usd,p_snapshot_at,
    p_snapshot_evidence_sha256
  )
  on conflict (account_ref,day_key) do update set
    peak_bot_floating_profit_usd = greatest(
      public.mt5_demo_account_guard_state.peak_bot_floating_profit_usd,
      excluded.peak_bot_floating_profit_usd,
      excluded.last_bot_floating_profit_usd
    ),
    last_bot_floating_profit_usd = excluded.last_bot_floating_profit_usd,
    last_snapshot_at = excluded.last_snapshot_at,
    last_snapshot_evidence_sha256 = excluded.last_snapshot_evidence_sha256,
    updated_at = now()
  where public.mt5_demo_account_guard_state.user_id = excluded.user_id
    and public.mt5_demo_account_guard_state.broker_login = excluded.broker_login
    and public.mt5_demo_account_guard_state.broker_server = excluded.broker_server
    and public.mt5_demo_account_guard_state.day_start_at = excluded.day_start_at
    and public.mt5_demo_account_guard_state.day_start_balance = excluded.day_start_balance
    and public.mt5_demo_account_guard_state.baseline_evidence_sha256 = excluded.baseline_evidence_sha256
    and excluded.last_snapshot_at > public.mt5_demo_account_guard_state.last_snapshot_at
  returning * into v_row;

  if not found then
    select * into v_row from public.mt5_demo_account_guard_state
     where account_ref = p_account_ref and day_key = p_day_key;
    if not found then raise exception 'MT5_DEMO_GUARD_STATE_WRITE_FAILED'; end if;
    if v_row.user_id <> p_user_id or v_row.broker_login <> p_broker_login
       or v_row.broker_server <> p_broker_server
       or v_row.day_start_balance <> p_day_start_balance
       or v_row.baseline_evidence_sha256 <> p_baseline_evidence_sha256
       or v_row.day_start_at <> p_day_start_at then
      raise exception 'MT5_DEMO_GUARD_BASELINE_IMMUTABLE';
    end if;
    if p_snapshot_at <= v_row.last_snapshot_at then
      raise exception 'MT5_DEMO_GUARD_SNAPSHOT_NOT_NEWER';
    end if;
  end if;

  return next v_row;
end;
$$;

revoke all on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) from public, anon, authenticated;
grant execute on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) to service_role;

     or p_day_key is null or p_broker_login is null or p_broker_login !~ '^[0-9]{3,24}
    raise exception 'MT5_DEMO_GUARD_EVIDENCE_INVALID';
  end if;

  insert into public.mt5_demo_account_guard_state (
    account_ref,user_id,day_key,broker_login,broker_server,
    day_start_at,day_start_balance,baseline_source,baseline_history_complete,
    baseline_history_from,baseline_history_through,baseline_evidence_sha256,
    peak_bot_floating_profit_usd,last_bot_floating_profit_usd,last_snapshot_at,
    last_snapshot_evidence_sha256
  ) values (
    p_account_ref,p_user_id,p_day_key,p_broker_login,p_broker_server,
    p_day_start_at,p_day_start_balance,p_baseline_source,p_baseline_history_complete,
    p_baseline_history_from,p_baseline_history_through,p_baseline_evidence_sha256,
    greatest(0,p_bot_floating_profit_usd),p_bot_floating_profit_usd,p_snapshot_at,
    p_snapshot_evidence_sha256
  )
  on conflict (account_ref,day_key) do update set
    peak_bot_floating_profit_usd = greatest(
      public.mt5_demo_account_guard_state.peak_bot_floating_profit_usd,
      excluded.peak_bot_floating_profit_usd,
      excluded.last_bot_floating_profit_usd
    ),
    last_bot_floating_profit_usd = excluded.last_bot_floating_profit_usd,
    last_snapshot_at = excluded.last_snapshot_at,
    last_snapshot_evidence_sha256 = excluded.last_snapshot_evidence_sha256,
    updated_at = now()
  where public.mt5_demo_account_guard_state.user_id = excluded.user_id
    and public.mt5_demo_account_guard_state.broker_login = excluded.broker_login
    and public.mt5_demo_account_guard_state.broker_server = excluded.broker_server
    and public.mt5_demo_account_guard_state.day_start_at = excluded.day_start_at
    and public.mt5_demo_account_guard_state.day_start_balance = excluded.day_start_balance
    and public.mt5_demo_account_guard_state.baseline_evidence_sha256 = excluded.baseline_evidence_sha256
    and excluded.last_snapshot_at > public.mt5_demo_account_guard_state.last_snapshot_at
  returning * into v_row;

  if not found then
    select * into v_row from public.mt5_demo_account_guard_state
     where account_ref = p_account_ref and day_key = p_day_key;
    if not found then raise exception 'MT5_DEMO_GUARD_STATE_WRITE_FAILED'; end if;
    if v_row.user_id <> p_user_id or v_row.broker_login <> p_broker_login
       or v_row.broker_server <> p_broker_server
       or v_row.day_start_balance <> p_day_start_balance
       or v_row.baseline_evidence_sha256 <> p_baseline_evidence_sha256
       or v_row.day_start_at <> p_day_start_at then
      raise exception 'MT5_DEMO_GUARD_BASELINE_IMMUTABLE';
    end if;
    if p_snapshot_at <= v_row.last_snapshot_at then
      raise exception 'MT5_DEMO_GUARD_SNAPSHOT_NOT_NEWER';
    end if;
  end if;

  return next v_row;
end;
$$;

revoke all on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) from public, anon, authenticated;
grant execute on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) to service_role;
),
  user_id uuid not null references auth.users(id) on delete cascade,
  day_key date not null,
  broker_login text not null check (broker_login ~ '^[0-9]{3,24}$'),
  broker_server text not null check (length(trim(broker_server)) between 2 and 128),
  day_start_at timestamptz not null,
  day_start_balance numeric(20,8) not null check (day_start_balance > 0),
  baseline_source text not null check (baseline_source = 'MT5_ACCOUNT_HISTORY'),
  baseline_history_complete boolean not null check (baseline_history_complete),
  baseline_history_from timestamptz not null,
  baseline_history_through timestamptz not null,
  baseline_evidence_sha256 text not null check (baseline_evidence_sha256 ~ '^[0-9a-f]{64}$'),
  peak_bot_floating_profit_usd numeric(20,8) not null default 0
    check (peak_bot_floating_profit_usd >= 0),
  last_bot_floating_profit_usd numeric(20,8) not null default 0,
  last_snapshot_at timestamptz not null,
  last_snapshot_evidence_sha256 text not null
    check (last_snapshot_evidence_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (account_ref, day_key),
  check (baseline_history_from <= day_start_at),
  check (baseline_history_through >= last_snapshot_at)
);

comment on table public.mt5_demo_account_guard_state is
  'Service-role-only MT5 DEMO daily baseline and monotonic bot floating-profit peak. Never initialize from an unverified current balance.';

alter table public.mt5_demo_account_guard_state enable row level security;
revoke all on public.mt5_demo_account_guard_state from public, anon, authenticated;
grant select, insert, update on public.mt5_demo_account_guard_state to service_role;

create or replace function public.mt5_update_demo_account_guard_state(
  p_user_id uuid,
  p_account_ref uuid,
  p_day_key date,
  p_broker_login text,
  p_broker_server text,
  p_day_start_at timestamptz,
  p_day_start_balance numeric,
  p_baseline_source text,
  p_baseline_history_complete boolean,
  p_baseline_history_from timestamptz,
  p_baseline_history_through timestamptz,
  p_baseline_evidence_sha256 text,
  p_bot_floating_profit_usd numeric,
  p_snapshot_at timestamptz,
  p_snapshot_evidence_sha256 text
)
returns setof public.mt5_demo_account_guard_state
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.mt5_demo_account_guard_state;
begin
  if p_user_id is null or p_account_ref is null or p_day_key is null
     or p_broker_login !~ '^[0-9]{3,24}$'
     or p_broker_server is null or length(trim(p_broker_server)) not between 2 and 128
     or p_day_start_at is null or p_day_start_balance is null or p_day_start_balance <= 0
     or p_baseline_source <> 'MT5_ACCOUNT_HISTORY'
     or p_baseline_history_complete is distinct from true
     or p_baseline_history_from is null or p_baseline_history_from > p_day_start_at
     or p_baseline_history_through is null or p_baseline_history_through < p_snapshot_at
     or p_baseline_evidence_sha256 !~ '^[0-9a-f]{64}$'
     or p_bot_floating_profit_usd is null
     or p_snapshot_at is null or p_snapshot_at > now() + interval '1 second'
     or p_snapshot_at < now() - interval '5 seconds'
     or p_snapshot_evidence_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'MT5_DEMO_GUARD_EVIDENCE_INVALID';
  end if;

  insert into public.mt5_demo_account_guard_state (
    account_ref,user_id,day_key,broker_login,broker_server,
    day_start_at,day_start_balance,baseline_source,baseline_history_complete,
    baseline_history_from,baseline_history_through,baseline_evidence_sha256,
    peak_bot_floating_profit_usd,last_bot_floating_profit_usd,last_snapshot_at,
    last_snapshot_evidence_sha256
  ) values (
    p_account_ref,p_user_id,p_day_key,p_broker_login,p_broker_server,
    p_day_start_at,p_day_start_balance,p_baseline_source,p_baseline_history_complete,
    p_baseline_history_from,p_baseline_history_through,p_baseline_evidence_sha256,
    greatest(0,p_bot_floating_profit_usd),p_bot_floating_profit_usd,p_snapshot_at,
    p_snapshot_evidence_sha256
  )
  on conflict (account_ref,day_key) do update set
    peak_bot_floating_profit_usd = greatest(
      public.mt5_demo_account_guard_state.peak_bot_floating_profit_usd,
      excluded.peak_bot_floating_profit_usd,
      excluded.last_bot_floating_profit_usd
    ),
    last_bot_floating_profit_usd = excluded.last_bot_floating_profit_usd,
    last_snapshot_at = excluded.last_snapshot_at,
    last_snapshot_evidence_sha256 = excluded.last_snapshot_evidence_sha256,
    updated_at = now()
  where public.mt5_demo_account_guard_state.user_id = excluded.user_id
    and public.mt5_demo_account_guard_state.broker_login = excluded.broker_login
    and public.mt5_demo_account_guard_state.broker_server = excluded.broker_server
    and public.mt5_demo_account_guard_state.day_start_at = excluded.day_start_at
    and public.mt5_demo_account_guard_state.day_start_balance = excluded.day_start_balance
    and public.mt5_demo_account_guard_state.baseline_evidence_sha256 = excluded.baseline_evidence_sha256
    and excluded.last_snapshot_at > public.mt5_demo_account_guard_state.last_snapshot_at
  returning * into v_row;

  if not found then
    select * into v_row from public.mt5_demo_account_guard_state
     where account_ref = p_account_ref and day_key = p_day_key;
    if not found then raise exception 'MT5_DEMO_GUARD_STATE_WRITE_FAILED'; end if;
    if v_row.user_id <> p_user_id or v_row.broker_login <> p_broker_login
       or v_row.broker_server <> p_broker_server
       or v_row.day_start_balance <> p_day_start_balance
       or v_row.baseline_evidence_sha256 <> p_baseline_evidence_sha256
       or v_row.day_start_at <> p_day_start_at then
      raise exception 'MT5_DEMO_GUARD_BASELINE_IMMUTABLE';
    end if;
    if p_snapshot_at <= v_row.last_snapshot_at then
      raise exception 'MT5_DEMO_GUARD_SNAPSHOT_NOT_NEWER';
    end if;
  end if;

  return next v_row;
end;
$$;

revoke all on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) from public, anon, authenticated;
grant execute on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) to service_role;

     or p_broker_server is null or length(trim(p_broker_server)) not between 2 and 128
     or p_broker_server ~ '[[:cntrl:]]'
     or p_day_start_at is null or p_day_start_balance is null or p_day_start_balance <= 0
     or p_day_start_balance::text in ('NaN','Infinity','-Infinity')
     or p_baseline_source is distinct from 'MT5_ACCOUNT_HISTORY'
     or p_baseline_history_complete is distinct from true
     or p_baseline_history_from is null or p_baseline_history_from > p_day_start_at
     or p_baseline_history_through is null or p_snapshot_at is null
     or p_baseline_history_through < p_snapshot_at
     or p_baseline_evidence_sha256 is null or p_baseline_evidence_sha256 !~ '^[0-9a-f]{64}
    raise exception 'MT5_DEMO_GUARD_EVIDENCE_INVALID';
  end if;

  insert into public.mt5_demo_account_guard_state (
    account_ref,user_id,day_key,broker_login,broker_server,
    day_start_at,day_start_balance,baseline_source,baseline_history_complete,
    baseline_history_from,baseline_history_through,baseline_evidence_sha256,
    peak_bot_floating_profit_usd,last_bot_floating_profit_usd,last_snapshot_at,
    last_snapshot_evidence_sha256
  ) values (
    p_account_ref,p_user_id,p_day_key,p_broker_login,p_broker_server,
    p_day_start_at,p_day_start_balance,p_baseline_source,p_baseline_history_complete,
    p_baseline_history_from,p_baseline_history_through,p_baseline_evidence_sha256,
    greatest(0,p_bot_floating_profit_usd),p_bot_floating_profit_usd,p_snapshot_at,
    p_snapshot_evidence_sha256
  )
  on conflict (account_ref,day_key) do update set
    peak_bot_floating_profit_usd = greatest(
      public.mt5_demo_account_guard_state.peak_bot_floating_profit_usd,
      excluded.peak_bot_floating_profit_usd,
      excluded.last_bot_floating_profit_usd
    ),
    last_bot_floating_profit_usd = excluded.last_bot_floating_profit_usd,
    last_snapshot_at = excluded.last_snapshot_at,
    last_snapshot_evidence_sha256 = excluded.last_snapshot_evidence_sha256,
    updated_at = now()
  where public.mt5_demo_account_guard_state.user_id = excluded.user_id
    and public.mt5_demo_account_guard_state.broker_login = excluded.broker_login
    and public.mt5_demo_account_guard_state.broker_server = excluded.broker_server
    and public.mt5_demo_account_guard_state.day_start_at = excluded.day_start_at
    and public.mt5_demo_account_guard_state.day_start_balance = excluded.day_start_balance
    and public.mt5_demo_account_guard_state.baseline_evidence_sha256 = excluded.baseline_evidence_sha256
    and excluded.last_snapshot_at > public.mt5_demo_account_guard_state.last_snapshot_at
  returning * into v_row;

  if not found then
    select * into v_row from public.mt5_demo_account_guard_state
     where account_ref = p_account_ref and day_key = p_day_key;
    if not found then raise exception 'MT5_DEMO_GUARD_STATE_WRITE_FAILED'; end if;
    if v_row.user_id <> p_user_id or v_row.broker_login <> p_broker_login
       or v_row.broker_server <> p_broker_server
       or v_row.day_start_balance <> p_day_start_balance
       or v_row.baseline_evidence_sha256 <> p_baseline_evidence_sha256
       or v_row.day_start_at <> p_day_start_at then
      raise exception 'MT5_DEMO_GUARD_BASELINE_IMMUTABLE';
    end if;
    if p_snapshot_at <= v_row.last_snapshot_at then
      raise exception 'MT5_DEMO_GUARD_SNAPSHOT_NOT_NEWER';
    end if;
  end if;

  return next v_row;
end;
$$;

revoke all on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) from public, anon, authenticated;
grant execute on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) to service_role;
),
  user_id uuid not null references auth.users(id) on delete cascade,
  day_key date not null,
  broker_login text not null check (broker_login ~ '^[0-9]{3,24}$'),
  broker_server text not null check (length(trim(broker_server)) between 2 and 128),
  day_start_at timestamptz not null,
  day_start_balance numeric(20,8) not null check (day_start_balance > 0),
  baseline_source text not null check (baseline_source = 'MT5_ACCOUNT_HISTORY'),
  baseline_history_complete boolean not null check (baseline_history_complete),
  baseline_history_from timestamptz not null,
  baseline_history_through timestamptz not null,
  baseline_evidence_sha256 text not null check (baseline_evidence_sha256 ~ '^[0-9a-f]{64}$'),
  peak_bot_floating_profit_usd numeric(20,8) not null default 0
    check (peak_bot_floating_profit_usd >= 0),
  last_bot_floating_profit_usd numeric(20,8) not null default 0,
  last_snapshot_at timestamptz not null,
  last_snapshot_evidence_sha256 text not null
    check (last_snapshot_evidence_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (account_ref, day_key),
  check (baseline_history_from <= day_start_at),
  check (baseline_history_through >= last_snapshot_at)
);

comment on table public.mt5_demo_account_guard_state is
  'Service-role-only MT5 DEMO daily baseline and monotonic bot floating-profit peak. Never initialize from an unverified current balance.';

alter table public.mt5_demo_account_guard_state enable row level security;
revoke all on public.mt5_demo_account_guard_state from public, anon, authenticated;
grant select, insert, update on public.mt5_demo_account_guard_state to service_role;

create or replace function public.mt5_update_demo_account_guard_state(
  p_user_id uuid,
  p_account_ref uuid,
  p_day_key date,
  p_broker_login text,
  p_broker_server text,
  p_day_start_at timestamptz,
  p_day_start_balance numeric,
  p_baseline_source text,
  p_baseline_history_complete boolean,
  p_baseline_history_from timestamptz,
  p_baseline_history_through timestamptz,
  p_baseline_evidence_sha256 text,
  p_bot_floating_profit_usd numeric,
  p_snapshot_at timestamptz,
  p_snapshot_evidence_sha256 text
)
returns setof public.mt5_demo_account_guard_state
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.mt5_demo_account_guard_state;
begin
  if p_user_id is null or p_account_ref is null or p_day_key is null
     or p_broker_login !~ '^[0-9]{3,24}$'
     or p_broker_server is null or length(trim(p_broker_server)) not between 2 and 128
     or p_day_start_at is null or p_day_start_balance is null or p_day_start_balance <= 0
     or p_baseline_source <> 'MT5_ACCOUNT_HISTORY'
     or p_baseline_history_complete is distinct from true
     or p_baseline_history_from is null or p_baseline_history_from > p_day_start_at
     or p_baseline_history_through is null or p_baseline_history_through < p_snapshot_at
     or p_baseline_evidence_sha256 !~ '^[0-9a-f]{64}$'
     or p_bot_floating_profit_usd is null
     or p_snapshot_at is null or p_snapshot_at > now() + interval '1 second'
     or p_snapshot_at < now() - interval '5 seconds'
     or p_snapshot_evidence_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'MT5_DEMO_GUARD_EVIDENCE_INVALID';
  end if;

  insert into public.mt5_demo_account_guard_state (
    account_ref,user_id,day_key,broker_login,broker_server,
    day_start_at,day_start_balance,baseline_source,baseline_history_complete,
    baseline_history_from,baseline_history_through,baseline_evidence_sha256,
    peak_bot_floating_profit_usd,last_bot_floating_profit_usd,last_snapshot_at,
    last_snapshot_evidence_sha256
  ) values (
    p_account_ref,p_user_id,p_day_key,p_broker_login,p_broker_server,
    p_day_start_at,p_day_start_balance,p_baseline_source,p_baseline_history_complete,
    p_baseline_history_from,p_baseline_history_through,p_baseline_evidence_sha256,
    greatest(0,p_bot_floating_profit_usd),p_bot_floating_profit_usd,p_snapshot_at,
    p_snapshot_evidence_sha256
  )
  on conflict (account_ref,day_key) do update set
    peak_bot_floating_profit_usd = greatest(
      public.mt5_demo_account_guard_state.peak_bot_floating_profit_usd,
      excluded.peak_bot_floating_profit_usd,
      excluded.last_bot_floating_profit_usd
    ),
    last_bot_floating_profit_usd = excluded.last_bot_floating_profit_usd,
    last_snapshot_at = excluded.last_snapshot_at,
    last_snapshot_evidence_sha256 = excluded.last_snapshot_evidence_sha256,
    updated_at = now()
  where public.mt5_demo_account_guard_state.user_id = excluded.user_id
    and public.mt5_demo_account_guard_state.broker_login = excluded.broker_login
    and public.mt5_demo_account_guard_state.broker_server = excluded.broker_server
    and public.mt5_demo_account_guard_state.day_start_at = excluded.day_start_at
    and public.mt5_demo_account_guard_state.day_start_balance = excluded.day_start_balance
    and public.mt5_demo_account_guard_state.baseline_evidence_sha256 = excluded.baseline_evidence_sha256
    and excluded.last_snapshot_at > public.mt5_demo_account_guard_state.last_snapshot_at
  returning * into v_row;

  if not found then
    select * into v_row from public.mt5_demo_account_guard_state
     where account_ref = p_account_ref and day_key = p_day_key;
    if not found then raise exception 'MT5_DEMO_GUARD_STATE_WRITE_FAILED'; end if;
    if v_row.user_id <> p_user_id or v_row.broker_login <> p_broker_login
       or v_row.broker_server <> p_broker_server
       or v_row.day_start_balance <> p_day_start_balance
       or v_row.baseline_evidence_sha256 <> p_baseline_evidence_sha256
       or v_row.day_start_at <> p_day_start_at then
      raise exception 'MT5_DEMO_GUARD_BASELINE_IMMUTABLE';
    end if;
    if p_snapshot_at <= v_row.last_snapshot_at then
      raise exception 'MT5_DEMO_GUARD_SNAPSHOT_NOT_NEWER';
    end if;
  end if;

  return next v_row;
end;
$$;

revoke all on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) from public, anon, authenticated;
grant execute on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) to service_role;

     or p_bot_floating_profit_usd is null
     or p_bot_floating_profit_usd::text in ('NaN','Infinity','-Infinity')
     or p_snapshot_at > now() + interval '1 second'
     or p_snapshot_at < now() - interval '5 seconds'
     or p_snapshot_evidence_sha256 is null or p_snapshot_evidence_sha256 !~ '^[0-9a-f]{64}
    raise exception 'MT5_DEMO_GUARD_EVIDENCE_INVALID';
  end if;

  insert into public.mt5_demo_account_guard_state (
    account_ref,user_id,day_key,broker_login,broker_server,
    day_start_at,day_start_balance,baseline_source,baseline_history_complete,
    baseline_history_from,baseline_history_through,baseline_evidence_sha256,
    peak_bot_floating_profit_usd,last_bot_floating_profit_usd,last_snapshot_at,
    last_snapshot_evidence_sha256
  ) values (
    p_account_ref,p_user_id,p_day_key,p_broker_login,p_broker_server,
    p_day_start_at,p_day_start_balance,p_baseline_source,p_baseline_history_complete,
    p_baseline_history_from,p_baseline_history_through,p_baseline_evidence_sha256,
    greatest(0,p_bot_floating_profit_usd),p_bot_floating_profit_usd,p_snapshot_at,
    p_snapshot_evidence_sha256
  )
  on conflict (account_ref,day_key) do update set
    peak_bot_floating_profit_usd = greatest(
      public.mt5_demo_account_guard_state.peak_bot_floating_profit_usd,
      excluded.peak_bot_floating_profit_usd,
      excluded.last_bot_floating_profit_usd
    ),
    last_bot_floating_profit_usd = excluded.last_bot_floating_profit_usd,
    last_snapshot_at = excluded.last_snapshot_at,
    last_snapshot_evidence_sha256 = excluded.last_snapshot_evidence_sha256,
    updated_at = now()
  where public.mt5_demo_account_guard_state.user_id = excluded.user_id
    and public.mt5_demo_account_guard_state.broker_login = excluded.broker_login
    and public.mt5_demo_account_guard_state.broker_server = excluded.broker_server
    and public.mt5_demo_account_guard_state.day_start_at = excluded.day_start_at
    and public.mt5_demo_account_guard_state.day_start_balance = excluded.day_start_balance
    and public.mt5_demo_account_guard_state.baseline_evidence_sha256 = excluded.baseline_evidence_sha256
    and excluded.last_snapshot_at > public.mt5_demo_account_guard_state.last_snapshot_at
  returning * into v_row;

  if not found then
    select * into v_row from public.mt5_demo_account_guard_state
     where account_ref = p_account_ref and day_key = p_day_key;
    if not found then raise exception 'MT5_DEMO_GUARD_STATE_WRITE_FAILED'; end if;
    if v_row.user_id <> p_user_id or v_row.broker_login <> p_broker_login
       or v_row.broker_server <> p_broker_server
       or v_row.day_start_balance <> p_day_start_balance
       or v_row.baseline_evidence_sha256 <> p_baseline_evidence_sha256
       or v_row.day_start_at <> p_day_start_at then
      raise exception 'MT5_DEMO_GUARD_BASELINE_IMMUTABLE';
    end if;
    if p_snapshot_at <= v_row.last_snapshot_at then
      raise exception 'MT5_DEMO_GUARD_SNAPSHOT_NOT_NEWER';
    end if;
  end if;

  return next v_row;
end;
$$;

revoke all on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) from public, anon, authenticated;
grant execute on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) to service_role;
),
  user_id uuid not null references auth.users(id) on delete cascade,
  day_key date not null,
  broker_login text not null check (broker_login ~ '^[0-9]{3,24}$'),
  broker_server text not null check (length(trim(broker_server)) between 2 and 128),
  day_start_at timestamptz not null,
  day_start_balance numeric(20,8) not null check (day_start_balance > 0),
  baseline_source text not null check (baseline_source = 'MT5_ACCOUNT_HISTORY'),
  baseline_history_complete boolean not null check (baseline_history_complete),
  baseline_history_from timestamptz not null,
  baseline_history_through timestamptz not null,
  baseline_evidence_sha256 text not null check (baseline_evidence_sha256 ~ '^[0-9a-f]{64}$'),
  peak_bot_floating_profit_usd numeric(20,8) not null default 0
    check (peak_bot_floating_profit_usd >= 0),
  last_bot_floating_profit_usd numeric(20,8) not null default 0,
  last_snapshot_at timestamptz not null,
  last_snapshot_evidence_sha256 text not null
    check (last_snapshot_evidence_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (account_ref, day_key),
  check (baseline_history_from <= day_start_at),
  check (baseline_history_through >= last_snapshot_at)
);

comment on table public.mt5_demo_account_guard_state is
  'Service-role-only MT5 DEMO daily baseline and monotonic bot floating-profit peak. Never initialize from an unverified current balance.';

alter table public.mt5_demo_account_guard_state enable row level security;
revoke all on public.mt5_demo_account_guard_state from public, anon, authenticated;
grant select, insert, update on public.mt5_demo_account_guard_state to service_role;

create or replace function public.mt5_update_demo_account_guard_state(
  p_user_id uuid,
  p_account_ref uuid,
  p_day_key date,
  p_broker_login text,
  p_broker_server text,
  p_day_start_at timestamptz,
  p_day_start_balance numeric,
  p_baseline_source text,
  p_baseline_history_complete boolean,
  p_baseline_history_from timestamptz,
  p_baseline_history_through timestamptz,
  p_baseline_evidence_sha256 text,
  p_bot_floating_profit_usd numeric,
  p_snapshot_at timestamptz,
  p_snapshot_evidence_sha256 text
)
returns setof public.mt5_demo_account_guard_state
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.mt5_demo_account_guard_state;
begin
  if p_user_id is null or p_account_ref is null or p_day_key is null
     or p_broker_login !~ '^[0-9]{3,24}$'
     or p_broker_server is null or length(trim(p_broker_server)) not between 2 and 128
     or p_day_start_at is null or p_day_start_balance is null or p_day_start_balance <= 0
     or p_baseline_source <> 'MT5_ACCOUNT_HISTORY'
     or p_baseline_history_complete is distinct from true
     or p_baseline_history_from is null or p_baseline_history_from > p_day_start_at
     or p_baseline_history_through is null or p_baseline_history_through < p_snapshot_at
     or p_baseline_evidence_sha256 !~ '^[0-9a-f]{64}$'
     or p_bot_floating_profit_usd is null
     or p_snapshot_at is null or p_snapshot_at > now() + interval '1 second'
     or p_snapshot_at < now() - interval '5 seconds'
     or p_snapshot_evidence_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'MT5_DEMO_GUARD_EVIDENCE_INVALID';
  end if;

  insert into public.mt5_demo_account_guard_state (
    account_ref,user_id,day_key,broker_login,broker_server,
    day_start_at,day_start_balance,baseline_source,baseline_history_complete,
    baseline_history_from,baseline_history_through,baseline_evidence_sha256,
    peak_bot_floating_profit_usd,last_bot_floating_profit_usd,last_snapshot_at,
    last_snapshot_evidence_sha256
  ) values (
    p_account_ref,p_user_id,p_day_key,p_broker_login,p_broker_server,
    p_day_start_at,p_day_start_balance,p_baseline_source,p_baseline_history_complete,
    p_baseline_history_from,p_baseline_history_through,p_baseline_evidence_sha256,
    greatest(0,p_bot_floating_profit_usd),p_bot_floating_profit_usd,p_snapshot_at,
    p_snapshot_evidence_sha256
  )
  on conflict (account_ref,day_key) do update set
    peak_bot_floating_profit_usd = greatest(
      public.mt5_demo_account_guard_state.peak_bot_floating_profit_usd,
      excluded.peak_bot_floating_profit_usd,
      excluded.last_bot_floating_profit_usd
    ),
    last_bot_floating_profit_usd = excluded.last_bot_floating_profit_usd,
    last_snapshot_at = excluded.last_snapshot_at,
    last_snapshot_evidence_sha256 = excluded.last_snapshot_evidence_sha256,
    updated_at = now()
  where public.mt5_demo_account_guard_state.user_id = excluded.user_id
    and public.mt5_demo_account_guard_state.broker_login = excluded.broker_login
    and public.mt5_demo_account_guard_state.broker_server = excluded.broker_server
    and public.mt5_demo_account_guard_state.day_start_at = excluded.day_start_at
    and public.mt5_demo_account_guard_state.day_start_balance = excluded.day_start_balance
    and public.mt5_demo_account_guard_state.baseline_evidence_sha256 = excluded.baseline_evidence_sha256
    and excluded.last_snapshot_at > public.mt5_demo_account_guard_state.last_snapshot_at
  returning * into v_row;

  if not found then
    select * into v_row from public.mt5_demo_account_guard_state
     where account_ref = p_account_ref and day_key = p_day_key;
    if not found then raise exception 'MT5_DEMO_GUARD_STATE_WRITE_FAILED'; end if;
    if v_row.user_id <> p_user_id or v_row.broker_login <> p_broker_login
       or v_row.broker_server <> p_broker_server
       or v_row.day_start_balance <> p_day_start_balance
       or v_row.baseline_evidence_sha256 <> p_baseline_evidence_sha256
       or v_row.day_start_at <> p_day_start_at then
      raise exception 'MT5_DEMO_GUARD_BASELINE_IMMUTABLE';
    end if;
    if p_snapshot_at <= v_row.last_snapshot_at then
      raise exception 'MT5_DEMO_GUARD_SNAPSHOT_NOT_NEWER';
    end if;
  end if;

  return next v_row;
end;
$$;

revoke all on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) from public, anon, authenticated;
grant execute on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) to service_role;
 then
    raise exception 'MT5_DEMO_GUARD_EVIDENCE_INVALID';
  end if;

  insert into public.mt5_demo_account_guard_state (
    account_ref,user_id,day_key,broker_login,broker_server,
    day_start_at,day_start_balance,baseline_source,baseline_history_complete,
    baseline_history_from,baseline_history_through,baseline_evidence_sha256,
    peak_bot_floating_profit_usd,last_bot_floating_profit_usd,last_snapshot_at,
    last_snapshot_evidence_sha256
  ) values (
    p_account_ref,p_user_id,p_day_key,p_broker_login,p_broker_server,
    p_day_start_at,p_day_start_balance,p_baseline_source,p_baseline_history_complete,
    p_baseline_history_from,p_baseline_history_through,p_baseline_evidence_sha256,
    greatest(0,p_bot_floating_profit_usd),p_bot_floating_profit_usd,p_snapshot_at,
    p_snapshot_evidence_sha256
  )
  on conflict (account_ref,day_key) do update set
    peak_bot_floating_profit_usd = greatest(
      public.mt5_demo_account_guard_state.peak_bot_floating_profit_usd,
      excluded.peak_bot_floating_profit_usd,
      excluded.last_bot_floating_profit_usd
    ),
    last_bot_floating_profit_usd = excluded.last_bot_floating_profit_usd,
    last_snapshot_at = excluded.last_snapshot_at,
    last_snapshot_evidence_sha256 = excluded.last_snapshot_evidence_sha256,
    updated_at = now()
  where public.mt5_demo_account_guard_state.user_id = excluded.user_id
    and public.mt5_demo_account_guard_state.broker_login = excluded.broker_login
    and public.mt5_demo_account_guard_state.broker_server = excluded.broker_server
    and public.mt5_demo_account_guard_state.day_start_at = excluded.day_start_at
    and public.mt5_demo_account_guard_state.day_start_balance = excluded.day_start_balance
    and public.mt5_demo_account_guard_state.baseline_evidence_sha256 = excluded.baseline_evidence_sha256
    and excluded.last_snapshot_at > public.mt5_demo_account_guard_state.last_snapshot_at
  returning * into v_row;

  if not found then
    select * into v_row from public.mt5_demo_account_guard_state
     where account_ref = p_account_ref and day_key = p_day_key;
    if not found then raise exception 'MT5_DEMO_GUARD_STATE_WRITE_FAILED'; end if;
    if v_row.user_id <> p_user_id or v_row.broker_login <> p_broker_login
       or v_row.broker_server <> p_broker_server
       or v_row.day_start_balance <> p_day_start_balance
       or v_row.baseline_evidence_sha256 <> p_baseline_evidence_sha256
       or v_row.day_start_at <> p_day_start_at then
      raise exception 'MT5_DEMO_GUARD_BASELINE_IMMUTABLE';
    end if;
    if p_snapshot_at <= v_row.last_snapshot_at then
      raise exception 'MT5_DEMO_GUARD_SNAPSHOT_NOT_NEWER';
    end if;
  end if;

  return next v_row;
end;
$$;

revoke all on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) from public, anon, authenticated;
grant execute on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) to service_role;
),
  user_id uuid not null references auth.users(id) on delete cascade,
  day_key date not null,
  broker_login text not null check (broker_login ~ '^[0-9]{3,24}$'),
  broker_server text not null check (length(trim(broker_server)) between 2 and 128),
  day_start_at timestamptz not null,
  day_start_balance numeric(20,8) not null check (day_start_balance > 0),
  baseline_source text not null check (baseline_source = 'MT5_ACCOUNT_HISTORY'),
  baseline_history_complete boolean not null check (baseline_history_complete),
  baseline_history_from timestamptz not null,
  baseline_history_through timestamptz not null,
  baseline_evidence_sha256 text not null check (baseline_evidence_sha256 ~ '^[0-9a-f]{64}$'),
  peak_bot_floating_profit_usd numeric(20,8) not null default 0
    check (peak_bot_floating_profit_usd >= 0),
  last_bot_floating_profit_usd numeric(20,8) not null default 0,
  last_snapshot_at timestamptz not null,
  last_snapshot_evidence_sha256 text not null
    check (last_snapshot_evidence_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (account_ref, day_key),
  check (baseline_history_from <= day_start_at),
  check (baseline_history_through >= last_snapshot_at)
);

comment on table public.mt5_demo_account_guard_state is
  'Service-role-only MT5 DEMO daily baseline and monotonic bot floating-profit peak. Never initialize from an unverified current balance.';

alter table public.mt5_demo_account_guard_state enable row level security;
revoke all on public.mt5_demo_account_guard_state from public, anon, authenticated;
grant select, insert, update on public.mt5_demo_account_guard_state to service_role;

create or replace function public.mt5_update_demo_account_guard_state(
  p_user_id uuid,
  p_account_ref uuid,
  p_day_key date,
  p_broker_login text,
  p_broker_server text,
  p_day_start_at timestamptz,
  p_day_start_balance numeric,
  p_baseline_source text,
  p_baseline_history_complete boolean,
  p_baseline_history_from timestamptz,
  p_baseline_history_through timestamptz,
  p_baseline_evidence_sha256 text,
  p_bot_floating_profit_usd numeric,
  p_snapshot_at timestamptz,
  p_snapshot_evidence_sha256 text
)
returns setof public.mt5_demo_account_guard_state
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.mt5_demo_account_guard_state;
begin
  if p_user_id is null or p_account_ref is null or p_day_key is null
     or p_broker_login !~ '^[0-9]{3,24}$'
     or p_broker_server is null or length(trim(p_broker_server)) not between 2 and 128
     or p_day_start_at is null or p_day_start_balance is null or p_day_start_balance <= 0
     or p_baseline_source <> 'MT5_ACCOUNT_HISTORY'
     or p_baseline_history_complete is distinct from true
     or p_baseline_history_from is null or p_baseline_history_from > p_day_start_at
     or p_baseline_history_through is null or p_baseline_history_through < p_snapshot_at
     or p_baseline_evidence_sha256 !~ '^[0-9a-f]{64}$'
     or p_bot_floating_profit_usd is null
     or p_snapshot_at is null or p_snapshot_at > now() + interval '1 second'
     or p_snapshot_at < now() - interval '5 seconds'
     or p_snapshot_evidence_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'MT5_DEMO_GUARD_EVIDENCE_INVALID';
  end if;

  insert into public.mt5_demo_account_guard_state (
    account_ref,user_id,day_key,broker_login,broker_server,
    day_start_at,day_start_balance,baseline_source,baseline_history_complete,
    baseline_history_from,baseline_history_through,baseline_evidence_sha256,
    peak_bot_floating_profit_usd,last_bot_floating_profit_usd,last_snapshot_at,
    last_snapshot_evidence_sha256
  ) values (
    p_account_ref,p_user_id,p_day_key,p_broker_login,p_broker_server,
    p_day_start_at,p_day_start_balance,p_baseline_source,p_baseline_history_complete,
    p_baseline_history_from,p_baseline_history_through,p_baseline_evidence_sha256,
    greatest(0,p_bot_floating_profit_usd),p_bot_floating_profit_usd,p_snapshot_at,
    p_snapshot_evidence_sha256
  )
  on conflict (account_ref,day_key) do update set
    peak_bot_floating_profit_usd = greatest(
      public.mt5_demo_account_guard_state.peak_bot_floating_profit_usd,
      excluded.peak_bot_floating_profit_usd,
      excluded.last_bot_floating_profit_usd
    ),
    last_bot_floating_profit_usd = excluded.last_bot_floating_profit_usd,
    last_snapshot_at = excluded.last_snapshot_at,
    last_snapshot_evidence_sha256 = excluded.last_snapshot_evidence_sha256,
    updated_at = now()
  where public.mt5_demo_account_guard_state.user_id = excluded.user_id
    and public.mt5_demo_account_guard_state.broker_login = excluded.broker_login
    and public.mt5_demo_account_guard_state.broker_server = excluded.broker_server
    and public.mt5_demo_account_guard_state.day_start_at = excluded.day_start_at
    and public.mt5_demo_account_guard_state.day_start_balance = excluded.day_start_balance
    and public.mt5_demo_account_guard_state.baseline_evidence_sha256 = excluded.baseline_evidence_sha256
    and excluded.last_snapshot_at > public.mt5_demo_account_guard_state.last_snapshot_at
  returning * into v_row;

  if not found then
    select * into v_row from public.mt5_demo_account_guard_state
     where account_ref = p_account_ref and day_key = p_day_key;
    if not found then raise exception 'MT5_DEMO_GUARD_STATE_WRITE_FAILED'; end if;
    if v_row.user_id <> p_user_id or v_row.broker_login <> p_broker_login
       or v_row.broker_server <> p_broker_server
       or v_row.day_start_balance <> p_day_start_balance
       or v_row.baseline_evidence_sha256 <> p_baseline_evidence_sha256
       or v_row.day_start_at <> p_day_start_at then
      raise exception 'MT5_DEMO_GUARD_BASELINE_IMMUTABLE';
    end if;
    if p_snapshot_at <= v_row.last_snapshot_at then
      raise exception 'MT5_DEMO_GUARD_SNAPSHOT_NOT_NEWER';
    end if;
  end if;

  return next v_row;
end;
$$;

revoke all on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) from public, anon, authenticated;
grant execute on function public.mt5_update_demo_account_guard_state(
  uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,
  timestamptz,text,numeric,timestamptz,text
) to service_role;
