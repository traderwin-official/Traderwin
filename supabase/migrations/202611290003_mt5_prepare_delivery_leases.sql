-- Delivery leases for non-executable MT5 PREPARE envelopes.
-- This is a durable at-least-once handoff layer only. It cannot submit broker orders.
create table if not exists public.mt5_execution_command_deliveries (
  command_id uuid primary key references public.mt5_execution_commands(command_id) on delete restrict,
  account_mode text not null check (account_mode in ('DEMO','REAL')),
  account_ref text not null check (length(btrim(account_ref)) between 1 and 160),
  state text not null default 'READY' check (state in ('READY','LEASED','ACKNOWLEDGED')),
  lease_id uuid,
  terminal_id text,
  lease_expires_at timestamptz,
  delivery_attempts integer not null default 0 check (delivery_attempts >= 0),
  acknowledged_at timestamptz,
  acknowledged_digest text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (state = 'READY' and lease_id is null and terminal_id is null
      and lease_expires_at is null and acknowledged_at is null and acknowledged_digest is null)
    or
    (state = 'LEASED' and lease_id is not null and terminal_id is not null
      and lease_expires_at is not null and acknowledged_at is null and acknowledged_digest is null)
    or
    (state = 'ACKNOWLEDGED' and lease_id is not null and terminal_id is not null
      and lease_expires_at is not null and acknowledged_at is not null
      and acknowledged_digest is not null and acknowledged_digest ~ '^[0-9a-f]{64}
  )
);

create index if not exists mt5_execution_command_deliveries_ready_idx
  on public.mt5_execution_command_deliveries(account_mode, account_ref, state, lease_expires_at);

create table if not exists public.mt5_execution_command_delivery_events (
  event_id bigint generated always as identity primary key,
  command_id uuid not null references public.mt5_execution_commands(command_id) on delete restrict,
  account_mode text not null check (account_mode in ('DEMO','REAL')),
  account_ref text not null,
  event_type text not null check (event_type in ('CLAIMED','LEASE_RECLAIMED','ACKNOWLEDGED')),
  lease_id uuid not null,
  terminal_id text not null,
  delivery_attempt integer not null check (delivery_attempt > 0),
  payload_digest text not null check (payload_digest ~ '^[0-9a-f]{64}$'),
  event_data jsonb not null default '{}'::jsonb check (jsonb_typeof(event_data) = 'object'),
  created_at timestamptz not null default now()
);

alter table public.mt5_execution_command_deliveries enable row level security;
alter table public.mt5_execution_command_delivery_events enable row level security;
revoke all on public.mt5_execution_command_deliveries from public, anon, authenticated;
revoke all on public.mt5_execution_command_delivery_events from public, anon, authenticated;
grant select on public.mt5_execution_command_deliveries to service_role;
grant select on public.mt5_execution_command_delivery_events to service_role;

drop trigger if exists mt5_execution_command_delivery_events_append_only
  on public.mt5_execution_command_delivery_events;
create trigger mt5_execution_command_delivery_events_append_only
  before update or delete on public.mt5_execution_command_delivery_events
  for each row execute function public.traderwin_reject_mt5_ledger_mutation();

-- Backfill PREPARED commands and ensure every future PREPARE gets a READY delivery row.
insert into public.mt5_execution_command_deliveries(command_id, account_mode, account_ref)
select command_id, account_mode, account_ref
  from public.mt5_execution_commands
 where status = 'PREPARED' and execution_authorized = false
on conflict (command_id) do nothing;

create or replace function public.traderwin_create_mt5_prepare_delivery()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  insert into public.mt5_execution_command_deliveries(command_id, account_mode, account_ref)
  values (new.command_id, new.account_mode, new.account_ref);
  return new;
end;
$$;

drop trigger if exists mt5_execution_commands_create_delivery on public.mt5_execution_commands;
create trigger mt5_execution_commands_create_delivery
  after insert on public.mt5_execution_commands
  for each row execute function public.traderwin_create_mt5_prepare_delivery();

create or replace function public.traderwin_claim_mt5_prepare_commands(
  p_account_mode text,
  p_account_ref text,
  p_login bigint,
  p_broker_server text,
  p_terminal_id text,
  p_lease_seconds integer,
  p_batch_size integer
)
returns table (
  command_id uuid,
  lease_id uuid,
  payload jsonb,
  payload_digest text,
  expires_at timestamptz,
  lease_expires_at timestamptz,
  delivery_attempt integer
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_delivery record;
  v_new_lease uuid;
  v_lease_expires timestamptz;
  v_event_type text;
begin
  if p_account_mode is null or p_account_mode not in ('DEMO','REAL')
     or p_account_ref is null or length(btrim(p_account_ref)) not between 1 and 160
     or p_login is null or p_login <= 0
     or p_broker_server is null or length(btrim(p_broker_server)) not between 1 and 160
     or p_terminal_id is null or length(btrim(p_terminal_id)) not between 1 and 128
     or p_lease_seconds is null or p_lease_seconds not between 5 and 60
     or p_batch_size is null or p_batch_size not between 1 and 10 then
    raise exception 'Invalid MT5 PREPARE delivery claim';
  end if;

  for v_delivery in
    select d.command_id, d.state, d.delivery_attempts, d.lease_expires_at,
           c.payload, c.payload_digest, c.expires_at, c.sequence
      from public.mt5_execution_command_deliveries d
      join public.mt5_execution_commands c on c.command_id = d.command_id
     where d.account_mode = p_account_mode
       and d.account_ref = p_account_ref
       and c.login = p_login
       and c.broker_server = p_broker_server
       and c.status = 'PREPARED'
       and c.execution_authorized = false
       and c.expires_at > now()
       and (d.state = 'READY' or (d.state = 'LEASED' and d.lease_expires_at <= now()))
     order by c.sequence
     limit p_batch_size
     for update of d skip locked
  loop
    v_event_type := case when v_delivery.state = 'LEASED'
      then 'LEASE_RECLAIMED' else 'CLAIMED' end;
    v_new_lease := gen_random_uuid();
    v_lease_expires := least(now() + make_interval(secs => p_lease_seconds), v_delivery.expires_at);

    update public.mt5_execution_command_deliveries
       set state = 'LEASED',
           lease_id = v_new_lease,
           terminal_id = p_terminal_id,
           lease_expires_at = v_lease_expires,
           delivery_attempts = delivery_attempts + 1,
           updated_at = now()
     where mt5_execution_command_deliveries.command_id = v_delivery.command_id;

    insert into public.mt5_execution_command_delivery_events(
      command_id, account_mode, account_ref, event_type, lease_id,
      terminal_id, delivery_attempt, payload_digest, event_data
    ) values (
      v_delivery.command_id, p_account_mode, p_account_ref, v_event_type,
      v_new_lease, p_terminal_id, v_delivery.delivery_attempts + 1,
      v_delivery.payload_digest,
      jsonb_build_object('leaseExpiresAt', v_lease_expires, 'accountLogin', p_login,
        'brokerServer', p_broker_server)
    );

    command_id := v_delivery.command_id;
    lease_id := v_new_lease;
    payload := v_delivery.payload;
    payload_digest := v_delivery.payload_digest;
    expires_at := v_delivery.expires_at;
    lease_expires_at := v_lease_expires;
    delivery_attempt := v_delivery.delivery_attempts + 1;
    return next;
  end loop;
end;
$$;

create or replace function public.traderwin_ack_mt5_prepare_delivery(
  p_command_id uuid,
  p_account_mode text,
  p_account_ref text,
  p_login bigint,
  p_broker_server text,
  p_terminal_id text,
  p_lease_id uuid,
  p_payload_digest text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_delivery public.mt5_execution_command_deliveries%rowtype;
  v_command public.mt5_execution_commands%rowtype;
begin
  if p_command_id is null or p_account_mode is null or p_account_mode not in ('DEMO','REAL')
     or p_account_ref is null or p_login is null or p_login <= 0
     or p_broker_server is null or p_terminal_id is null
     or p_lease_id is null or p_payload_digest is null or p_payload_digest !~ '^[0-9a-f]{64}
    raise exception 'Invalid MT5 PREPARE delivery acknowledgement';
  end if;

  select * into v_delivery
    from public.mt5_execution_command_deliveries
   where command_id = p_command_id
     and account_mode = p_account_mode and account_ref = p_account_ref
   for update;

  if not found then
    raise exception 'MT5 PREPARE delivery lease was not found';
  end if;

  select * into v_command from public.mt5_execution_commands
   where command_id = p_command_id
     and account_mode = p_account_mode and account_ref = p_account_ref
     and login = p_login and broker_server = p_broker_server
     and payload_digest = p_payload_digest
     and status = 'PREPARED' and execution_authorized = false;

  if not found then
    raise exception 'MT5 PREPARE acknowledgement account or digest mismatch';
  end if;

  if v_delivery.state = 'ACKNOWLEDGED'
     and v_delivery.lease_id = p_lease_id
     and v_delivery.terminal_id = p_terminal_id
     and v_delivery.acknowledged_digest = p_payload_digest then
    return true;
  end if;

  if v_delivery.state <> 'LEASED'
     or v_delivery.lease_id <> p_lease_id
     or v_delivery.terminal_id <> p_terminal_id
     or v_delivery.lease_expires_at <= now()
     or v_command.expires_at <= now() then
    raise exception 'MT5 PREPARE delivery is not owned by an active lease';
  end if;

  update public.mt5_execution_command_deliveries
     set state = 'ACKNOWLEDGED',
         acknowledged_at = now(),
         acknowledged_digest = p_payload_digest,
         updated_at = now()
   where command_id = p_command_id;

  insert into public.mt5_execution_command_delivery_events(
    command_id, account_mode, account_ref, event_type, lease_id,
    terminal_id, delivery_attempt, payload_digest, event_data
  ) values (
    p_command_id, p_account_mode, p_account_ref, 'ACKNOWLEDGED', p_lease_id,
    p_terminal_id, v_delivery.delivery_attempts, p_payload_digest,
    jsonb_build_object('acknowledgedAt', now(), 'meaning', 'TERMINAL_STORED_PREPARE_ONLY')
  );

  return true;
end;
$$;

revoke all on function public.traderwin_create_mt5_prepare_delivery()
  from public, anon, authenticated;
revoke all on function public.traderwin_claim_mt5_prepare_commands(text,text,bigint,text,text,integer,integer)
  from public, anon, authenticated;
revoke all on function public.traderwin_ack_mt5_prepare_delivery(uuid,text,text,bigint,text,text,uuid,text)
  from public, anon, authenticated;
grant execute on function public.traderwin_claim_mt5_prepare_commands(text,text,bigint,text,text,integer,integer)
  to service_role;
grant execute on function public.traderwin_ack_mt5_prepare_delivery(uuid,text,text,bigint,text,text,uuid,text)
  to service_role;

comment on table public.mt5_execution_command_deliveries is
  'Service-only at-least-once leases for signed non-executable MT5 PREPARE envelopes. Acknowledgement means terminal-local storage only, never broker execution.';
comment on table public.mt5_execution_command_delivery_events is
  'Append-only audit events for PREPARE delivery leases and terminal-local acknowledgement.';
)
  )
);

create index if not exists mt5_execution_command_deliveries_ready_idx
  on public.mt5_execution_command_deliveries(account_mode, account_ref, state, lease_expires_at);

create table if not exists public.mt5_execution_command_delivery_events (
  event_id bigint generated always as identity primary key,
  command_id uuid not null references public.mt5_execution_commands(command_id) on delete restrict,
  account_mode text not null check (account_mode in ('DEMO','REAL')),
  account_ref text not null,
  event_type text not null check (event_type in ('CLAIMED','LEASE_RECLAIMED','ACKNOWLEDGED')),
  lease_id uuid not null,
  terminal_id text not null,
  delivery_attempt integer not null check (delivery_attempt > 0),
  payload_digest text not null check (payload_digest ~ '^[0-9a-f]{64}$'),
  event_data jsonb not null default '{}'::jsonb check (jsonb_typeof(event_data) = 'object'),
  created_at timestamptz not null default now()
);

alter table public.mt5_execution_command_deliveries enable row level security;
alter table public.mt5_execution_command_delivery_events enable row level security;
revoke all on public.mt5_execution_command_deliveries from public, anon, authenticated;
revoke all on public.mt5_execution_command_delivery_events from public, anon, authenticated;
grant select on public.mt5_execution_command_deliveries to service_role;
grant select on public.mt5_execution_command_delivery_events to service_role;

drop trigger if exists mt5_execution_command_delivery_events_append_only
  on public.mt5_execution_command_delivery_events;
create trigger mt5_execution_command_delivery_events_append_only
  before update or delete on public.mt5_execution_command_delivery_events
  for each row execute function public.traderwin_reject_mt5_ledger_mutation();

-- Backfill PREPARED commands and ensure every future PREPARE gets a READY delivery row.
insert into public.mt5_execution_command_deliveries(command_id, account_mode, account_ref)
select command_id, account_mode, account_ref
  from public.mt5_execution_commands
 where status = 'PREPARED' and execution_authorized = false
on conflict (command_id) do nothing;

create or replace function public.traderwin_create_mt5_prepare_delivery()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  insert into public.mt5_execution_command_deliveries(command_id, account_mode, account_ref)
  values (new.command_id, new.account_mode, new.account_ref);
  return new;
end;
$$;

drop trigger if exists mt5_execution_commands_create_delivery on public.mt5_execution_commands;
create trigger mt5_execution_commands_create_delivery
  after insert on public.mt5_execution_commands
  for each row execute function public.traderwin_create_mt5_prepare_delivery();

create or replace function public.traderwin_claim_mt5_prepare_commands(
  p_account_mode text,
  p_account_ref text,
  p_login bigint,
  p_broker_server text,
  p_terminal_id text,
  p_lease_seconds integer,
  p_batch_size integer
)
returns table (
  command_id uuid,
  lease_id uuid,
  payload jsonb,
  payload_digest text,
  expires_at timestamptz,
  lease_expires_at timestamptz,
  delivery_attempt integer
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_delivery record;
  v_new_lease uuid;
  v_lease_expires timestamptz;
  v_event_type text;
begin
  if p_account_mode is null or p_account_mode not in ('DEMO','REAL')
     or p_account_ref is null or length(btrim(p_account_ref)) not between 1 and 160
     or p_login is null or p_login <= 0
     or p_broker_server is null or length(btrim(p_broker_server)) not between 1 and 160
     or p_terminal_id is null or length(btrim(p_terminal_id)) not between 1 and 128
     or p_lease_seconds is null or p_lease_seconds not between 5 and 60
     or p_batch_size is null or p_batch_size not between 1 and 10 then
    raise exception 'Invalid MT5 PREPARE delivery claim';
  end if;

  for v_delivery in
    select d.command_id, d.state, d.delivery_attempts, d.lease_expires_at,
           c.payload, c.payload_digest, c.expires_at, c.sequence
      from public.mt5_execution_command_deliveries d
      join public.mt5_execution_commands c on c.command_id = d.command_id
     where d.account_mode = p_account_mode
       and d.account_ref = p_account_ref
       and c.login = p_login
       and c.broker_server = p_broker_server
       and c.status = 'PREPARED'
       and c.execution_authorized = false
       and c.expires_at > now()
       and (d.state = 'READY' or (d.state = 'LEASED' and d.lease_expires_at <= now()))
     order by c.sequence
     limit p_batch_size
     for update of d skip locked
  loop
    v_event_type := case when v_delivery.state = 'LEASED'
      then 'LEASE_RECLAIMED' else 'CLAIMED' end;
    v_new_lease := gen_random_uuid();
    v_lease_expires := least(now() + make_interval(secs => p_lease_seconds), v_delivery.expires_at);

    update public.mt5_execution_command_deliveries
       set state = 'LEASED',
           lease_id = v_new_lease,
           terminal_id = p_terminal_id,
           lease_expires_at = v_lease_expires,
           delivery_attempts = delivery_attempts + 1,
           updated_at = now()
     where mt5_execution_command_deliveries.command_id = v_delivery.command_id;

    insert into public.mt5_execution_command_delivery_events(
      command_id, account_mode, account_ref, event_type, lease_id,
      terminal_id, delivery_attempt, payload_digest, event_data
    ) values (
      v_delivery.command_id, p_account_mode, p_account_ref, v_event_type,
      v_new_lease, p_terminal_id, v_delivery.delivery_attempts + 1,
      v_delivery.payload_digest,
      jsonb_build_object('leaseExpiresAt', v_lease_expires, 'accountLogin', p_login,
        'brokerServer', p_broker_server)
    );

    command_id := v_delivery.command_id;
    lease_id := v_new_lease;
    payload := v_delivery.payload;
    payload_digest := v_delivery.payload_digest;
    expires_at := v_delivery.expires_at;
    lease_expires_at := v_lease_expires;
    delivery_attempt := v_delivery.delivery_attempts + 1;
    return next;
  end loop;
end;
$$;

create or replace function public.traderwin_ack_mt5_prepare_delivery(
  p_command_id uuid,
  p_account_mode text,
  p_account_ref text,
  p_login bigint,
  p_broker_server text,
  p_terminal_id text,
  p_lease_id uuid,
  p_payload_digest text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_delivery public.mt5_execution_command_deliveries%rowtype;
  v_command public.mt5_execution_commands%rowtype;
begin
  if p_command_id is null or p_account_mode not in ('DEMO','REAL')
     or p_account_ref is null or p_login is null or p_login <= 0
     or p_broker_server is null or p_terminal_id is null
     or p_lease_id is null or p_payload_digest !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid MT5 PREPARE delivery acknowledgement';
  end if;

  select * into v_delivery
    from public.mt5_execution_command_deliveries
   where command_id = p_command_id
     and account_mode = p_account_mode and account_ref = p_account_ref
   for update;

  if not found then
    raise exception 'MT5 PREPARE delivery lease was not found';
  end if;

  select * into v_command from public.mt5_execution_commands
   where command_id = p_command_id
     and account_mode = p_account_mode and account_ref = p_account_ref
     and login = p_login and broker_server = p_broker_server
     and payload_digest = p_payload_digest
     and status = 'PREPARED' and execution_authorized = false;

  if not found then
    raise exception 'MT5 PREPARE acknowledgement account or digest mismatch';
  end if;

  if v_delivery.state = 'ACKNOWLEDGED'
     and v_delivery.lease_id = p_lease_id
     and v_delivery.terminal_id = p_terminal_id
     and v_delivery.acknowledged_digest = p_payload_digest then
    return true;
  end if;

  if v_delivery.state <> 'LEASED'
     or v_delivery.lease_id <> p_lease_id
     or v_delivery.terminal_id <> p_terminal_id
     or v_delivery.lease_expires_at <= now()
     or v_command.expires_at <= now() then
    raise exception 'MT5 PREPARE delivery is not owned by an active lease';
  end if;

  update public.mt5_execution_command_deliveries
     set state = 'ACKNOWLEDGED',
         acknowledged_at = now(),
         acknowledged_digest = p_payload_digest,
         updated_at = now()
   where command_id = p_command_id;

  insert into public.mt5_execution_command_delivery_events(
    command_id, account_mode, account_ref, event_type, lease_id,
    terminal_id, delivery_attempt, payload_digest, event_data
  ) values (
    p_command_id, p_account_mode, p_account_ref, 'ACKNOWLEDGED', p_lease_id,
    p_terminal_id, v_delivery.delivery_attempts, p_payload_digest,
    jsonb_build_object('acknowledgedAt', now(), 'meaning', 'TERMINAL_STORED_PREPARE_ONLY')
  );

  return true;
end;
$$;

revoke all on function public.traderwin_create_mt5_prepare_delivery()
  from public, anon, authenticated;
revoke all on function public.traderwin_claim_mt5_prepare_commands(text,text,bigint,text,text,integer,integer)
  from public, anon, authenticated;
revoke all on function public.traderwin_ack_mt5_prepare_delivery(uuid,text,text,bigint,text,text,uuid,text)
  from public, anon, authenticated;
grant execute on function public.traderwin_claim_mt5_prepare_commands(text,text,bigint,text,text,integer,integer)
  to service_role;
grant execute on function public.traderwin_ack_mt5_prepare_delivery(uuid,text,text,bigint,text,text,uuid,text)
  to service_role;

comment on table public.mt5_execution_command_deliveries is
  'Service-only at-least-once leases for signed non-executable MT5 PREPARE envelopes. Acknowledgement means terminal-local storage only, never broker execution.';
comment on table public.mt5_execution_command_delivery_events is
  'Append-only audit events for PREPARE delivery leases and terminal-local acknowledgement.';
 then
    raise exception 'Invalid MT5 PREPARE delivery acknowledgement';
  end if;

  select * into v_delivery
    from public.mt5_execution_command_deliveries
   where command_id = p_command_id
     and account_mode = p_account_mode and account_ref = p_account_ref
   for update;

  if not found then
    raise exception 'MT5 PREPARE delivery lease was not found';
  end if;

  select * into v_command from public.mt5_execution_commands
   where command_id = p_command_id
     and account_mode = p_account_mode and account_ref = p_account_ref
     and login = p_login and broker_server = p_broker_server
     and payload_digest = p_payload_digest
     and status = 'PREPARED' and execution_authorized = false;

  if not found then
    raise exception 'MT5 PREPARE acknowledgement account or digest mismatch';
  end if;

  if v_delivery.state = 'ACKNOWLEDGED'
     and v_delivery.lease_id = p_lease_id
     and v_delivery.terminal_id = p_terminal_id
     and v_delivery.acknowledged_digest = p_payload_digest then
    return true;
  end if;

  if v_delivery.state <> 'LEASED'
     or v_delivery.lease_id <> p_lease_id
     or v_delivery.terminal_id <> p_terminal_id
     or v_delivery.lease_expires_at <= now()
     or v_command.expires_at <= now() then
    raise exception 'MT5 PREPARE delivery is not owned by an active lease';
  end if;

  update public.mt5_execution_command_deliveries
     set state = 'ACKNOWLEDGED',
         acknowledged_at = now(),
         acknowledged_digest = p_payload_digest,
         updated_at = now()
   where command_id = p_command_id;

  insert into public.mt5_execution_command_delivery_events(
    command_id, account_mode, account_ref, event_type, lease_id,
    terminal_id, delivery_attempt, payload_digest, event_data
  ) values (
    p_command_id, p_account_mode, p_account_ref, 'ACKNOWLEDGED', p_lease_id,
    p_terminal_id, v_delivery.delivery_attempts, p_payload_digest,
    jsonb_build_object('acknowledgedAt', now(), 'meaning', 'TERMINAL_STORED_PREPARE_ONLY')
  );

  return true;
end;
$$;

revoke all on function public.traderwin_create_mt5_prepare_delivery()
  from public, anon, authenticated;
revoke all on function public.traderwin_claim_mt5_prepare_commands(text,text,bigint,text,text,integer,integer)
  from public, anon, authenticated;
revoke all on function public.traderwin_ack_mt5_prepare_delivery(uuid,text,text,bigint,text,text,uuid,text)
  from public, anon, authenticated;
grant execute on function public.traderwin_claim_mt5_prepare_commands(text,text,bigint,text,text,integer,integer)
  to service_role;
grant execute on function public.traderwin_ack_mt5_prepare_delivery(uuid,text,text,bigint,text,text,uuid,text)
  to service_role;

comment on table public.mt5_execution_command_deliveries is
  'Service-only at-least-once leases for signed non-executable MT5 PREPARE envelopes. Acknowledgement means terminal-local storage only, never broker execution.';
comment on table public.mt5_execution_command_delivery_events is
  'Append-only audit events for PREPARE delivery leases and terminal-local acknowledgement.';
)
  )
);

create index if not exists mt5_execution_command_deliveries_ready_idx
  on public.mt5_execution_command_deliveries(account_mode, account_ref, state, lease_expires_at);

create table if not exists public.mt5_execution_command_delivery_events (
  event_id bigint generated always as identity primary key,
  command_id uuid not null references public.mt5_execution_commands(command_id) on delete restrict,
  account_mode text not null check (account_mode in ('DEMO','REAL')),
  account_ref text not null,
  event_type text not null check (event_type in ('CLAIMED','LEASE_RECLAIMED','ACKNOWLEDGED')),
  lease_id uuid not null,
  terminal_id text not null,
  delivery_attempt integer not null check (delivery_attempt > 0),
  payload_digest text not null check (payload_digest ~ '^[0-9a-f]{64}$'),
  event_data jsonb not null default '{}'::jsonb check (jsonb_typeof(event_data) = 'object'),
  created_at timestamptz not null default now()
);

alter table public.mt5_execution_command_deliveries enable row level security;
alter table public.mt5_execution_command_delivery_events enable row level security;
revoke all on public.mt5_execution_command_deliveries from public, anon, authenticated;
revoke all on public.mt5_execution_command_delivery_events from public, anon, authenticated;
grant select on public.mt5_execution_command_deliveries to service_role;
grant select on public.mt5_execution_command_delivery_events to service_role;

drop trigger if exists mt5_execution_command_delivery_events_append_only
  on public.mt5_execution_command_delivery_events;
create trigger mt5_execution_command_delivery_events_append_only
  before update or delete on public.mt5_execution_command_delivery_events
  for each row execute function public.traderwin_reject_mt5_ledger_mutation();

-- Backfill PREPARED commands and ensure every future PREPARE gets a READY delivery row.
insert into public.mt5_execution_command_deliveries(command_id, account_mode, account_ref)
select command_id, account_mode, account_ref
  from public.mt5_execution_commands
 where status = 'PREPARED' and execution_authorized = false
on conflict (command_id) do nothing;

create or replace function public.traderwin_create_mt5_prepare_delivery()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  insert into public.mt5_execution_command_deliveries(command_id, account_mode, account_ref)
  values (new.command_id, new.account_mode, new.account_ref);
  return new;
end;
$$;

drop trigger if exists mt5_execution_commands_create_delivery on public.mt5_execution_commands;
create trigger mt5_execution_commands_create_delivery
  after insert on public.mt5_execution_commands
  for each row execute function public.traderwin_create_mt5_prepare_delivery();

create or replace function public.traderwin_claim_mt5_prepare_commands(
  p_account_mode text,
  p_account_ref text,
  p_login bigint,
  p_broker_server text,
  p_terminal_id text,
  p_lease_seconds integer,
  p_batch_size integer
)
returns table (
  command_id uuid,
  lease_id uuid,
  payload jsonb,
  payload_digest text,
  expires_at timestamptz,
  lease_expires_at timestamptz,
  delivery_attempt integer
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_delivery record;
  v_new_lease uuid;
  v_lease_expires timestamptz;
  v_event_type text;
begin
  if p_account_mode is null or p_account_mode not in ('DEMO','REAL')
     or p_account_ref is null or length(btrim(p_account_ref)) not between 1 and 160
     or p_login is null or p_login <= 0
     or p_broker_server is null or length(btrim(p_broker_server)) not between 1 and 160
     or p_terminal_id is null or length(btrim(p_terminal_id)) not between 1 and 128
     or p_lease_seconds is null or p_lease_seconds not between 5 and 60
     or p_batch_size is null or p_batch_size not between 1 and 10 then
    raise exception 'Invalid MT5 PREPARE delivery claim';
  end if;

  for v_delivery in
    select d.command_id, d.state, d.delivery_attempts, d.lease_expires_at,
           c.payload, c.payload_digest, c.expires_at, c.sequence
      from public.mt5_execution_command_deliveries d
      join public.mt5_execution_commands c on c.command_id = d.command_id
     where d.account_mode = p_account_mode
       and d.account_ref = p_account_ref
       and c.login = p_login
       and c.broker_server = p_broker_server
       and c.status = 'PREPARED'
       and c.execution_authorized = false
       and c.expires_at > now()
       and (d.state = 'READY' or (d.state = 'LEASED' and d.lease_expires_at <= now()))
     order by c.sequence
     limit p_batch_size
     for update of d skip locked
  loop
    v_event_type := case when v_delivery.state = 'LEASED'
      then 'LEASE_RECLAIMED' else 'CLAIMED' end;
    v_new_lease := gen_random_uuid();
    v_lease_expires := least(now() + make_interval(secs => p_lease_seconds), v_delivery.expires_at);

    update public.mt5_execution_command_deliveries
       set state = 'LEASED',
           lease_id = v_new_lease,
           terminal_id = p_terminal_id,
           lease_expires_at = v_lease_expires,
           delivery_attempts = delivery_attempts + 1,
           updated_at = now()
     where mt5_execution_command_deliveries.command_id = v_delivery.command_id;

    insert into public.mt5_execution_command_delivery_events(
      command_id, account_mode, account_ref, event_type, lease_id,
      terminal_id, delivery_attempt, payload_digest, event_data
    ) values (
      v_delivery.command_id, p_account_mode, p_account_ref, v_event_type,
      v_new_lease, p_terminal_id, v_delivery.delivery_attempts + 1,
      v_delivery.payload_digest,
      jsonb_build_object('leaseExpiresAt', v_lease_expires, 'accountLogin', p_login,
        'brokerServer', p_broker_server)
    );

    command_id := v_delivery.command_id;
    lease_id := v_new_lease;
    payload := v_delivery.payload;
    payload_digest := v_delivery.payload_digest;
    expires_at := v_delivery.expires_at;
    lease_expires_at := v_lease_expires;
    delivery_attempt := v_delivery.delivery_attempts + 1;
    return next;
  end loop;
end;
$$;

create or replace function public.traderwin_ack_mt5_prepare_delivery(
  p_command_id uuid,
  p_account_mode text,
  p_account_ref text,
  p_login bigint,
  p_broker_server text,
  p_terminal_id text,
  p_lease_id uuid,
  p_payload_digest text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_delivery public.mt5_execution_command_deliveries%rowtype;
  v_command public.mt5_execution_commands%rowtype;
begin
  if p_command_id is null or p_account_mode not in ('DEMO','REAL')
     or p_account_ref is null or p_login is null or p_login <= 0
     or p_broker_server is null or p_terminal_id is null
     or p_lease_id is null or p_payload_digest !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid MT5 PREPARE delivery acknowledgement';
  end if;

  select * into v_delivery
    from public.mt5_execution_command_deliveries
   where command_id = p_command_id
     and account_mode = p_account_mode and account_ref = p_account_ref
   for update;

  if not found then
    raise exception 'MT5 PREPARE delivery lease was not found';
  end if;

  select * into v_command from public.mt5_execution_commands
   where command_id = p_command_id
     and account_mode = p_account_mode and account_ref = p_account_ref
     and login = p_login and broker_server = p_broker_server
     and payload_digest = p_payload_digest
     and status = 'PREPARED' and execution_authorized = false;

  if not found then
    raise exception 'MT5 PREPARE acknowledgement account or digest mismatch';
  end if;

  if v_delivery.state = 'ACKNOWLEDGED'
     and v_delivery.lease_id = p_lease_id
     and v_delivery.terminal_id = p_terminal_id
     and v_delivery.acknowledged_digest = p_payload_digest then
    return true;
  end if;

  if v_delivery.state <> 'LEASED'
     or v_delivery.lease_id <> p_lease_id
     or v_delivery.terminal_id <> p_terminal_id
     or v_delivery.lease_expires_at <= now()
     or v_command.expires_at <= now() then
    raise exception 'MT5 PREPARE delivery is not owned by an active lease';
  end if;

  update public.mt5_execution_command_deliveries
     set state = 'ACKNOWLEDGED',
         acknowledged_at = now(),
         acknowledged_digest = p_payload_digest,
         updated_at = now()
   where command_id = p_command_id;

  insert into public.mt5_execution_command_delivery_events(
    command_id, account_mode, account_ref, event_type, lease_id,
    terminal_id, delivery_attempt, payload_digest, event_data
  ) values (
    p_command_id, p_account_mode, p_account_ref, 'ACKNOWLEDGED', p_lease_id,
    p_terminal_id, v_delivery.delivery_attempts, p_payload_digest,
    jsonb_build_object('acknowledgedAt', now(), 'meaning', 'TERMINAL_STORED_PREPARE_ONLY')
  );

  return true;
end;
$$;

revoke all on function public.traderwin_create_mt5_prepare_delivery()
  from public, anon, authenticated;
revoke all on function public.traderwin_claim_mt5_prepare_commands(text,text,bigint,text,text,integer,integer)
  from public, anon, authenticated;
revoke all on function public.traderwin_ack_mt5_prepare_delivery(uuid,text,text,bigint,text,text,uuid,text)
  from public, anon, authenticated;
grant execute on function public.traderwin_claim_mt5_prepare_commands(text,text,bigint,text,text,integer,integer)
  to service_role;
grant execute on function public.traderwin_ack_mt5_prepare_delivery(uuid,text,text,bigint,text,text,uuid,text)
  to service_role;

comment on table public.mt5_execution_command_deliveries is
  'Service-only at-least-once leases for signed non-executable MT5 PREPARE envelopes. Acknowledgement means terminal-local storage only, never broker execution.';
comment on table public.mt5_execution_command_delivery_events is
  'Append-only audit events for PREPARE delivery leases and terminal-local acknowledgement.';
