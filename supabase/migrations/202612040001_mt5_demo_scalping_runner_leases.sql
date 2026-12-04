-- Atomic per-account lease and fencing token for the persistent MT5 DEMO runner.
-- This migration does not enable trading or create broker order commands.
create table if not exists public.mt5_demo_scalping_runner_leases (
  account_ref text primary key
    check (account_ref ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_mode text not null default 'DEMO' check (account_mode = 'DEMO'),
  lease_token uuid not null,
  acquired_at timestamptz not null,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now(),
  foreign key (account_ref,user_id,account_mode)
    references public.mt5_terminal_bindings(account_ref,user_id,account_mode) on delete cascade,
  check (expires_at > acquired_at)
);
comment on table public.mt5_demo_scalping_runner_leases is
  'Service-role-only account-scoped lease with fencing token. Prevents overlapping MT5 DEMO runner cycles; does not authorize broker execution.';
alter table public.mt5_demo_scalping_runner_leases enable row level security;
revoke all on public.mt5_demo_scalping_runner_leases from public,anon,authenticated,service_role;

create or replace function public.mt5_acquire_demo_scalping_runner_lease(
  p_user_id uuid,
  p_account_ref text,
  p_lease_token uuid,
  p_lease_seconds integer default 15
)
returns table(acquired boolean, lease_token uuid, expires_at timestamptz)
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_row public.mt5_demo_scalping_runner_leases;
begin
  if coalesce(auth.role(),'') <> 'service_role' then
    raise exception 'service role required' using errcode='42501';
  end if;
  if p_user_id is null or p_lease_token is null
     or p_account_ref is null
     or p_account_ref !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or p_lease_seconds is null or p_lease_seconds not between 5 and 30 then
    raise exception 'MT5_DEMO_RUNNER_LEASE_ARGUMENTS_INVALID' using errcode='22023';
  end if;
  if not exists (
    select 1 from public.mt5_terminal_bindings b
     where b.account_ref=p_account_ref and b.user_id=p_user_id
       and b.account_mode='DEMO' and b.connection_status='CONNECTED'
       and b.last_heartbeat_at >= v_now - interval '5 seconds'
       and b.last_heartbeat_at <= v_now + interval '1 second'
  ) then
    raise exception 'MT5_DEMO_RUNNER_ACCOUNT_NOT_FRESHLY_CONNECTED' using errcode='55000';
  end if;

  insert into public.mt5_demo_scalping_runner_leases as current_lease
    (account_ref,user_id,lease_token,acquired_at,expires_at,updated_at)
  values
    (p_account_ref,p_user_id,p_lease_token,v_now,
     v_now + make_interval(secs => p_lease_seconds),v_now)
  on conflict (account_ref) do update set
    user_id=excluded.user_id,
    lease_token=excluded.lease_token,
    acquired_at=excluded.acquired_at,
    expires_at=excluded.expires_at,
    updated_at=excluded.updated_at
  where current_lease.expires_at <= v_now
    and current_lease.user_id=excluded.user_id
  returning * into v_row;

  if found then
    return query select true,v_row.lease_token,v_row.expires_at;
  else
    return query select false,null::uuid,null::timestamptz;
  end if;
end;
$$;

create or replace function public.mt5_renew_demo_scalping_runner_lease(
  p_user_id uuid,
  p_account_ref text,
  p_lease_token uuid,
  p_lease_seconds integer default 15
)
returns table(renewed boolean, expires_at timestamptz)
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_expires timestamptz;
begin
  if coalesce(auth.role(),'') <> 'service_role' then
    raise exception 'service role required' using errcode='42501';
  end if;
  if p_user_id is null or p_lease_token is null
     or p_account_ref is null or p_lease_seconds not between 5 and 30 then
    raise exception 'MT5_DEMO_RUNNER_LEASE_ARGUMENTS_INVALID' using errcode='22023';
  end if;
  update public.mt5_demo_scalping_runner_leases l
     set expires_at=v_now + make_interval(secs => p_lease_seconds),updated_at=v_now
   where l.account_ref=p_account_ref and l.user_id=p_user_id
     and l.lease_token=p_lease_token and l.expires_at > v_now
     and exists (
       select 1 from public.mt5_terminal_bindings b
        where b.account_ref=l.account_ref and b.user_id=l.user_id
          and b.account_mode='DEMO' and b.connection_status='CONNECTED'
          and b.last_heartbeat_at >= v_now - interval '5 seconds'
          and b.last_heartbeat_at <= v_now + interval '1 second'
     )
  returning l.expires_at into v_expires;
  return query select v_expires is not null,v_expires;
end;
$$;

create or replace function public.mt5_release_demo_scalping_runner_lease(
  p_user_id uuid,
  p_account_ref text,
  p_lease_token uuid
)
returns boolean
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare v_deleted integer;
begin
  if coalesce(auth.role(),'') <> 'service_role' then
    raise exception 'service role required' using errcode='42501';
  end if;
  if p_user_id is null or p_lease_token is null or p_account_ref is null then
    raise exception 'MT5_DEMO_RUNNER_LEASE_ARGUMENTS_INVALID' using errcode='22023';
  end if;
  delete from public.mt5_demo_scalping_runner_leases
   where account_ref=p_account_ref and user_id=p_user_id and lease_token=p_lease_token;
  get diagnostics v_deleted = row_count;
  return v_deleted=1;
end;
$$;

revoke all on function public.mt5_acquire_demo_scalping_runner_lease(uuid,text,uuid,integer) from public,anon,authenticated;
revoke all on function public.mt5_renew_demo_scalping_runner_lease(uuid,text,uuid,integer) from public,anon,authenticated;
revoke all on function public.mt5_release_demo_scalping_runner_lease(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.mt5_acquire_demo_scalping_runner_lease(uuid,text,uuid,integer) to service_role;
grant execute on function public.mt5_renew_demo_scalping_runner_lease(uuid,text,uuid,integer) to service_role;
grant execute on function public.mt5_release_demo_scalping_runner_lease(uuid,text,uuid) to service_role;
