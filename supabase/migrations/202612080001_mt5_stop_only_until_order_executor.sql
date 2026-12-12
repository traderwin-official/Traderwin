-- Until the website bridge has a real strategy-driven broker order executor,
-- only STOP_BOT may be delivered to a terminal. This also neutralizes any
-- START_BOT rows created by older deployments before the API fail-closed guard.
update public.mt5_execution_commands
   set state = 'CANCELLED',
       acknowledged_at = coalesce(acknowledged_at, clock_timestamp())
 where account_mode = 'DEMO'
   and command_type = 'START_BOT'
   and state in ('QUEUED','DELIVERED');

create or replace function public.mt5_claim_execution_commands(
  p_account_ref text,
  p_limit integer default 5
)
returns setof public.mt5_execution_commands
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_limit integer := least(greatest(coalesce(p_limit, 5), 1), 10);
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;

  if p_account_ref is null or length(p_account_ref) < 8 then
    raise exception 'invalid account reference' using errcode = '22023';
  end if;

  update public.mt5_execution_commands
     set state = 'EXPIRED'
   where account_ref = p_account_ref
     and state in ('QUEUED','DELIVERED')
     and expires_at <= v_now;

  with eligible as (
    select c.id
      from public.mt5_execution_commands c
      join public.mt5_terminal_bindings b on b.account_ref = c.account_ref
     where c.account_ref = p_account_ref
       and c.account_mode = 'DEMO'
       and b.account_mode = 'DEMO'
       and b.connection_status = 'CONNECTED'
       and b.last_heartbeat_at >= v_now - interval '5 seconds'
       and b.last_heartbeat_at <= v_now
       and c.command_type = 'STOP_BOT'
       and c.state = 'QUEUED'
       and c.expires_at > v_now
     order by c.created_at
     for update of c skip locked
     limit v_limit
  )
  update public.mt5_execution_commands c
     set state = 'DELIVERED',
         delivered_at = coalesce(c.delivered_at, v_now),
         delivery_attempts = c.delivery_attempts + 1
    from eligible e
   where c.id = e.id;

  return query
  select c.*
    from public.mt5_execution_commands c
    join public.mt5_terminal_bindings b on b.account_ref = c.account_ref
   where c.account_ref = p_account_ref
     and c.account_mode = 'DEMO'
     and b.account_mode = 'DEMO'
     and b.connection_status = 'CONNECTED'
     and b.last_heartbeat_at >= v_now - interval '5 seconds'
       and b.last_heartbeat_at <= v_now
     and c.command_type = 'STOP_BOT'
     and c.state = 'DELIVERED'
     and c.expires_at > v_now
   order by c.created_at
   limit v_limit;
end;
$$;

revoke all on function public.mt5_claim_execution_commands(text, integer) from public, anon, authenticated;
grant execute on function public.mt5_claim_execution_commands(text, integer) to service_role;

comment on function public.mt5_claim_execution_commands(text, integer) is
  'DEMO-only MT5 poller. STOP_BOT only; START_BOT and order commands remain unclaimable until a reviewed broker-order executor release.';
