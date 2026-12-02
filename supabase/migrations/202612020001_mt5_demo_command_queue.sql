-- Durable, account-scoped MT5 terminal command queue.
-- This migration creates storage only. No command is sent until the bridge,
-- authenticated application API and terminal-side idempotency are implemented.
-- REAL commands are structurally prohibited in this first execution phase.

create table if not exists public.mt5_terminal_bindings (
  account_ref text primary key check (account_ref ~ '^[A-Za-z0-9_-]{8,160}$'),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_mode text not null check (account_mode in ('DEMO','REAL')),
  broker_login text not null check (broker_login ~ '^[0-9]{3,24}$'),
  broker_server text not null check (length(trim(broker_server)) between 2 and 160),
  broker_company text,
  connection_status text not null default 'PENDING'
    check (connection_status in ('PENDING','CONNECTED','DISCONNECTED','REVOKED')),
  last_heartbeat_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, account_mode, broker_login, broker_server),
  unique (account_ref, user_id, account_mode)
);

create index if not exists mt5_terminal_bindings_owner_idx
  on public.mt5_terminal_bindings(user_id, account_mode, connection_status);

create table if not exists public.mt5_execution_commands (
  id uuid primary key default gen_random_uuid(),
  account_ref text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  account_mode text not null default 'DEMO' check (account_mode = 'DEMO'),
  command_type text not null check (command_type in (
    'START_BOT','STOP_BOT','PLACE_MARKET_ORDER','CLOSE_POSITION','MODIFY_PROTECTION'
  )),
  client_order_id uuid,
  idempotency_key text not null check (length(idempotency_key) between 16 and 128),
  payload jsonb not null check (
    jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 16384
  ),
  state text not null default 'QUEUED' check (state in (
    'QUEUED','DELIVERED','ACKNOWLEDGED','REJECTED','UNKNOWN','EXPIRED','CANCELLED'
  )),
  delivery_attempts integer not null default 0 check (delivery_attempts between 0 and 1000),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  delivered_at timestamptz,
  acknowledged_at timestamptz,
  terminal_event_id text,
  terminal_result jsonb,
  error_code text,
  unique (account_ref, idempotency_key),
  unique (id, account_ref),
  foreign key (account_ref, user_id, account_mode)
    references public.mt5_terminal_bindings(account_ref, user_id, account_mode) on delete cascade,
  check (expires_at > created_at and expires_at <= created_at + interval '5 minutes'),
  check (terminal_result is null or (
    jsonb_typeof(terminal_result) = 'object' and octet_length(terminal_result::text) <= 8192
  ))
);

create unique index if not exists mt5_execution_commands_client_order_uidx
  on public.mt5_execution_commands(account_ref, client_order_id)
  where client_order_id is not null;
create index if not exists mt5_execution_commands_poll_idx
  on public.mt5_execution_commands(account_ref, state, created_at)
  where state in ('QUEUED','DELIVERED');
create index if not exists mt5_execution_commands_expiry_idx
  on public.mt5_execution_commands(expires_at)
  where state in ('QUEUED','DELIVERED');

create table if not exists public.mt5_execution_command_events (
  id uuid primary key default gen_random_uuid(),
  command_id uuid not null,
  account_ref text not null,
  foreign key (command_id, account_ref)
    references public.mt5_execution_commands(id, account_ref) on delete cascade,
  event_id text not null check (length(event_id) between 16 and 128),
  event_type text not null check (event_type in ('RECEIVED','REJECTED','UNKNOWN')),
  evidence jsonb not null default '{}'::jsonb check (
    jsonb_typeof(evidence) = 'object' and octet_length(evidence::text) <= 8192
  ),
  received_at timestamptz not null default now(),
  unique (account_ref, event_id)
);
create index if not exists mt5_execution_command_events_command_idx
  on public.mt5_execution_command_events(command_id, received_at);

alter table public.mt5_terminal_bindings enable row level security;
alter table public.mt5_execution_commands enable row level security;
alter table public.mt5_execution_command_events enable row level security;

revoke all on public.mt5_terminal_bindings from public, anon, authenticated;
revoke all on public.mt5_execution_commands from public, anon, authenticated;
revoke all on public.mt5_execution_command_events from public, anon, authenticated;
grant all on public.mt5_terminal_bindings to service_role;
grant all on public.mt5_execution_commands to service_role;
grant all on public.mt5_execution_command_events to service_role;

comment on table public.mt5_terminal_bindings is
  'Server-owned MT5 terminal/account binding. Browser clients cannot create or modify verified terminal identity.';
comment on table public.mt5_execution_commands is
  'Durable account-bound MT5 DEMO command outbox. REAL commands are prohibited by the account_mode CHECK constraint.';
comment on table public.mt5_execution_command_events is
  'Append-only terminal acknowledgement evidence, deduplicated by account-scoped event_id.';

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

  -- Unacknowledged deliveries are returned again with the same stable command
  -- and client-order IDs. Terminal-side deduplication is mandatory; a timeout
  -- must never create a new command or an automatic duplicate order.
  return query
  select c.*
    from public.mt5_execution_commands c
    join public.mt5_terminal_bindings b on b.account_ref = c.account_ref
   where c.account_ref = p_account_ref
     and c.account_mode = 'DEMO'
     and b.account_mode = 'DEMO'
     and b.connection_status = 'CONNECTED'
     and b.last_heartbeat_at >= v_now - interval '5 seconds'
     and c.state = 'DELIVERED'
     and c.expires_at > v_now
   order by c.created_at
   limit v_limit;
end;
$$;

create or replace function public.mt5_ack_execution_command(
  p_account_ref text,
  p_command_id uuid,
  p_event_id text,
  p_outcome text,
  p_evidence jsonb default '{}'::jsonb
)
returns public.mt5_execution_commands
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_command public.mt5_execution_commands;
  v_state text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;

  if p_account_ref is null or p_command_id is null
     or p_event_id is null or length(p_event_id) not between 16 and 128
     or p_outcome is null or p_outcome not in ('RECEIVED','REJECTED','UNKNOWN')
     or jsonb_typeof(coalesce(p_evidence, '{}'::jsonb)) <> 'object'
     or octet_length(coalesce(p_evidence, '{}'::jsonb)::text) > 8192 then
    raise exception 'invalid terminal acknowledgement' using errcode = '22023';
  end if;

  select * into v_command
    from public.mt5_execution_commands
   where id = p_command_id and account_ref = p_account_ref
     and account_mode = 'DEMO'
   for update;
  if not found then
    raise exception 'command not found for this DEMO account' using errcode = 'P0002';
  end if;

  insert into public.mt5_execution_command_events(
    command_id, account_ref, event_id, event_type, evidence
  ) values (
    p_command_id, p_account_ref, p_event_id, p_outcome, coalesce(p_evidence, '{}'::jsonb)
  ) on conflict (account_ref, event_id) do nothing;

  if not found then
    return v_command;
  end if;

  if v_command.state not in ('DELIVERED','ACKNOWLEDGED','REJECTED','UNKNOWN') then
    raise exception 'command is not in an acknowledgeable state' using errcode = '55000';
  end if;

  v_state := case p_outcome
    when 'RECEIVED' then 'ACKNOWLEDGED'
    when 'REJECTED' then 'REJECTED'
    else 'UNKNOWN'
  end;

  if v_command.state in ('REJECTED','UNKNOWN') and v_command.state <> v_state then
    raise exception 'terminal command state cannot be rewritten' using errcode = '55000';
  end if;

  update public.mt5_execution_commands
     set state = v_state,
         acknowledged_at = coalesce(acknowledged_at, clock_timestamp()),
         terminal_event_id = p_event_id,
         terminal_result = coalesce(p_evidence, '{}'::jsonb),
         error_code = case when p_outcome = 'REJECTED' then nullif(p_evidence->>'errorCode','') else error_code end
   where id = p_command_id
   returning * into v_command;

  return v_command;
end;
$$;

revoke all on function public.mt5_claim_execution_commands(text, integer) from public, anon, authenticated;
revoke all on function public.mt5_ack_execution_command(text, uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.mt5_claim_execution_commands(text, integer) to service_role;
grant execute on function public.mt5_ack_execution_command(text, uuid, text, text, jsonb) to service_role;
