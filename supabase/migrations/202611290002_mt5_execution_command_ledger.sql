-- Durable, account-scoped MT5 command preparation ledger.
-- Shared by DEMO and REAL, but intentionally has no terminal polling or execution RPC.
-- Every row is permanently non-authorized until a separately reviewed release migration.
create table if not exists public.mt5_execution_account_sequences (
  account_mode text not null check (account_mode in ('DEMO','REAL')),
  account_ref text not null check (length(btrim(account_ref)) between 1 and 160),
  last_sequence bigint not null default 0 check (last_sequence >= 0),
  updated_at timestamptz not null default now(),
  primary key (account_mode, account_ref)
);

create table if not exists public.mt5_execution_commands (
  command_id uuid primary key,
  account_mode text not null check (account_mode in ('DEMO','REAL')),
  account_ref text not null check (length(btrim(account_ref)) between 1 and 160),
  login bigint not null check (login > 0),
  broker_server text not null check (length(btrim(broker_server)) between 1 and 160),
  sequence bigint not null check (sequence > 0),
  idempotency_key text not null check (length(btrim(idempotency_key)) between 1 and 200),
  payload_digest text not null check (payload_digest ~ '^[0-9a-f]{64}$'),
  payload_signature text not null check (payload_signature ~ '^[0-9a-f]{64}
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  status text not null default 'PREPARED'
    check (status in ('PREPARED','QUEUED','CLAIMED','SUBMITTING','UNKNOWN',
      'ACCEPTED','PARTIALLY_FILLED','FILLED','REJECTED','CANCELLED','EXPIRED')),
  execution_authorized boolean not null default false check (execution_authorized = false),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  updated_at timestamptz not null default now(),
  unique (account_mode, account_ref, idempotency_key),
  unique (account_mode, account_ref, sequence),
  check (expires_at > created_at)
);

create index if not exists mt5_execution_commands_account_status_idx
  on public.mt5_execution_commands(account_mode, account_ref, status, sequence);

-- Append-only evidence that a signed preparation was durably recorded.
-- This first release intentionally records PREPARED only; no claim/submit event exists.
create table if not exists public.mt5_execution_command_events (
  event_id bigint generated always as identity primary key,
  command_id uuid not null references public.mt5_execution_commands(command_id) on delete restrict,
  account_mode text not null check (account_mode in ('DEMO','REAL')),
  account_ref text not null check (length(btrim(account_ref)) between 1 and 160),
  event_type text not null check (event_type = 'PREPARED'),
  payload_digest text not null check (payload_digest ~ '^[0-9a-f]{64}$'),
  event_data jsonb not null default '{}'::jsonb check (jsonb_typeof(event_data) = 'object'),
  created_at timestamptz not null default now(),
  unique (command_id, event_type)
);

alter table public.mt5_execution_account_sequences enable row level security;
alter table public.mt5_execution_commands enable row level security;
alter table public.mt5_execution_command_events enable row level security;
revoke all on public.mt5_execution_account_sequences from public, anon, authenticated;
revoke all on public.mt5_execution_commands from public, anon, authenticated;
revoke all on public.mt5_execution_command_events from public, anon, authenticated;
grant select on public.mt5_execution_account_sequences to service_role;
grant select on public.mt5_execution_commands to service_role;
grant select on public.mt5_execution_command_events to service_role;

comment on table public.mt5_execution_command_events is
  'Append-only audit evidence for signed PREPARED commands. No submit/claim event is currently supported.';

create or replace function public.traderwin_reject_mt5_ledger_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $mt5_guard$
begin
  raise exception 'MT5 PREPARE ledger rows are immutable; transition RPC is not implemented';
end;
$mt5_guard$;

drop trigger if exists mt5_execution_commands_immutable on public.mt5_execution_commands;
create trigger mt5_execution_commands_immutable
  before update or delete on public.mt5_execution_commands
  for each row execute function public.traderwin_reject_mt5_ledger_mutation();

drop trigger if exists mt5_execution_command_events_append_only on public.mt5_execution_command_events;
create trigger mt5_execution_command_events_append_only
  before update or delete on public.mt5_execution_command_events
  for each row execute function public.traderwin_reject_mt5_ledger_mutation();

comment on table public.mt5_execution_account_sequences is
  'Service-only monotonic sequence allocator, scoped independently to each MT5 account and mode.';
comment on table public.mt5_execution_commands is
  'Shared DEMO/REAL durable MT5 command ledger. Current release only stores signed PREPARED intents; execution_authorized is constrained false and no terminal polling RPC exists.';

create or replace function public.traderwin_reserve_mt5_command_sequence(
  p_account_mode text,
  p_account_ref text
)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_sequence bigint;
begin
  if p_account_mode is null or p_account_mode not in ('DEMO','REAL')
     or p_account_ref is null
     or length(btrim(p_account_ref)) not between 1 and 160 then
    raise exception 'Invalid MT5 account mode or account reference';
  end if;

  insert into public.mt5_execution_account_sequences as current_sequence
    (account_mode, account_ref, last_sequence)
  values (p_account_mode, p_account_ref, 1)
  on conflict (account_mode, account_ref)
  do update set last_sequence = current_sequence.last_sequence + 1,
                updated_at = now()
  returning last_sequence into v_sequence;

  return v_sequence;
end;
$$;

create or replace function public.traderwin_prepare_mt5_command(
  p_command_id uuid,
  p_account_mode text,
  p_account_ref text,
  p_login bigint,
  p_broker_server text,
  p_sequence bigint,
  p_idempotency_key text,
  p_payload_digest text,
  p_payload_signature text,
  p_payload jsonb,
  p_expires_at timestamptz
)
returns public.mt5_execution_commands
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_existing public.mt5_execution_commands%rowtype;
  v_command public.mt5_execution_commands%rowtype;
  v_last_sequence bigint;
  v_last_command_sequence bigint;
begin
  if p_command_id is null
     or p_account_mode is null
     or p_account_mode not in ('DEMO','REAL')
     or p_account_ref is null
     or length(btrim(p_account_ref)) not between 1 and 160
     or p_login is null or p_login <= 0
     or p_broker_server is null
     or length(btrim(p_broker_server)) not between 1 and 160
     or p_sequence is null or p_sequence <= 0
     or p_idempotency_key is null
     or length(btrim(p_idempotency_key)) not between 1 and 200
     or p_payload_digest is null
     or p_payload_digest !~ '^[0-9a-f]{64}$'
     or p_payload_signature is null
     or p_payload_signature !~ '^[0-9a-f]{64}
     or p_payload is null or jsonb_typeof(p_payload) <> 'object'
     or p_expires_at is null
     or p_expires_at <= now()
     or p_expires_at > now() + interval '2 minutes' then
    raise exception 'Invalid or expired MT5 command envelope';
  end if;

  -- The application verifies the HMAC before calling this service-role-only RPC.
  -- Store the signed envelope digest verbatim; do not re-hash PostgreSQL's JSONB
  -- text representation because its serialization is not the JS canonical form.
  if p_payload->>'payloadDigest' is distinct from p_payload_digest
     or p_payload->>'signature' is distinct from p_payload_signature
     or p_payload->>'protocolVersion' is distinct from 'SHARED_MT5_V1'
     or p_payload->>'action' is distinct from 'PREPARE'
     or p_payload->'payload' is null
     or jsonb_typeof(p_payload->'payload') <> 'object'
     or p_payload->'payload'->>'executionAuthorized' is distinct from 'false'
     or p_payload->'payload'->>'broker' is distinct from 'MT5'
     or p_payload->'payload'->>'accountMode' is distinct from p_account_mode
     or p_payload->'payload'->>'accountRef' is distinct from p_account_ref then
    raise exception 'MT5 command must be a signed, non-executable PREPARE envelope';
  end if;

  if p_payload->>'commandId' is distinct from p_command_id::text
     or p_payload->>'accountMode' is distinct from p_account_mode
     or p_payload->>'accountRef' is distinct from p_account_ref
     or p_payload->>'login' is distinct from p_login::text
     or p_payload->>'server' is distinct from p_broker_server
     or p_payload->>'sequence' is distinct from p_sequence::text
     or p_payload->>'idempotencyKey' is distinct from p_idempotency_key then
    raise exception 'MT5 command payload identity does not match ledger columns';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    p_account_mode || ':' || p_account_ref || ':' || p_idempotency_key, 0
  ));

  select * into v_existing
    from public.mt5_execution_commands
   where account_mode = p_account_mode
     and account_ref = p_account_ref
     and idempotency_key = p_idempotency_key;

  if found then
    if v_existing.payload_digest <> p_payload_digest
       or v_existing.payload_signature <> p_payload_signature then
      raise exception 'MT5 idempotency key reused with a different payload digest';
    end if;
    return v_existing;
  end if;

  if exists (select 1 from public.mt5_execution_commands where command_id = p_command_id) then
    raise exception 'MT5 command ID already exists';
  end if;

  select last_sequence into v_last_sequence
    from public.mt5_execution_account_sequences
   where account_mode = p_account_mode and account_ref = p_account_ref
   for update;

  if v_last_sequence is null or p_sequence > v_last_sequence then
    raise exception 'MT5 command sequence was not reserved for this account';
  end if;

  select coalesce(max(sequence), 0) into v_last_command_sequence
    from public.mt5_execution_commands
   where account_mode = p_account_mode and account_ref = p_account_ref;
  if p_sequence <= v_last_command_sequence then
    raise exception 'MT5 command sequence must increase monotonically for this account';
  end if;

  insert into public.mt5_execution_commands (
    command_id, account_mode, account_ref, login, broker_server, sequence,
    idempotency_key, payload_digest, payload_signature, payload,
    status, execution_authorized, expires_at
  ) values (
    p_command_id, p_account_mode, p_account_ref, p_login, p_broker_server, p_sequence,
    p_idempotency_key, p_payload_digest, p_payload_signature, p_payload,
    'PREPARED', false, p_expires_at
  )
  returning * into v_command;

  insert into public.mt5_execution_command_events (
    command_id, account_mode, account_ref, event_type, payload_digest, event_data
  ) values (
    p_command_id, p_account_mode, p_account_ref, 'PREPARED', p_payload_digest,
    jsonb_build_object('sequence', p_sequence, 'expiresAt', p_expires_at)
  );

  return v_command;
end;
$$;

revoke all on function public.traderwin_reserve_mt5_command_sequence(text,text)
  from public, anon, authenticated;
revoke all on function public.traderwin_prepare_mt5_command(
  uuid,text,text,bigint,text,bigint,text,text,text,jsonb,timestamptz
) from public, anon, authenticated;
grant execute on function public.traderwin_reserve_mt5_command_sequence(text,text)
  to service_role;
grant execute on function public.traderwin_prepare_mt5_command(
  uuid,text,text,bigint,text,bigint,text,text,text,jsonb,timestamptz
) to service_role;
),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  status text not null default 'PREPARED'
    check (status in ('PREPARED','QUEUED','CLAIMED','SUBMITTING','UNKNOWN',
      'ACCEPTED','PARTIALLY_FILLED','FILLED','REJECTED','CANCELLED','EXPIRED')),
  execution_authorized boolean not null default false check (execution_authorized = false),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  updated_at timestamptz not null default now(),
  unique (account_mode, account_ref, idempotency_key),
  unique (account_mode, account_ref, sequence),
  check (expires_at > created_at)
);

create index if not exists mt5_execution_commands_account_status_idx
  on public.mt5_execution_commands(account_mode, account_ref, status, sequence);

-- Append-only evidence that a signed preparation was durably recorded.
-- This first release intentionally records PREPARED only; no claim/submit event exists.
create table if not exists public.mt5_execution_command_events (
  event_id bigint generated always as identity primary key,
  command_id uuid not null references public.mt5_execution_commands(command_id) on delete restrict,
  account_mode text not null check (account_mode in ('DEMO','REAL')),
  account_ref text not null check (length(btrim(account_ref)) between 1 and 160),
  event_type text not null check (event_type = 'PREPARED'),
  payload_digest text not null check (payload_digest ~ '^[0-9a-f]{64}$'),
  event_data jsonb not null default '{}'::jsonb check (jsonb_typeof(event_data) = 'object'),
  created_at timestamptz not null default now(),
  unique (command_id, event_type)
);

alter table public.mt5_execution_account_sequences enable row level security;
alter table public.mt5_execution_commands enable row level security;
alter table public.mt5_execution_command_events enable row level security;
revoke all on public.mt5_execution_account_sequences from public, anon, authenticated;
revoke all on public.mt5_execution_commands from public, anon, authenticated;
revoke all on public.mt5_execution_command_events from public, anon, authenticated;
grant select on public.mt5_execution_account_sequences to service_role;
grant select on public.mt5_execution_commands to service_role;
grant select on public.mt5_execution_command_events to service_role;

comment on table public.mt5_execution_command_events is
  'Append-only audit evidence for signed PREPARED commands. No submit/claim event is currently supported.';

create or replace function public.traderwin_reject_mt5_ledger_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $mt5_guard$
begin
  raise exception 'MT5 PREPARE ledger rows are immutable; transition RPC is not implemented';
end;
$mt5_guard$;

drop trigger if exists mt5_execution_commands_immutable on public.mt5_execution_commands;
create trigger mt5_execution_commands_immutable
  before update or delete on public.mt5_execution_commands
  for each row execute function public.traderwin_reject_mt5_ledger_mutation();

drop trigger if exists mt5_execution_command_events_append_only on public.mt5_execution_command_events;
create trigger mt5_execution_command_events_append_only
  before update or delete on public.mt5_execution_command_events
  for each row execute function public.traderwin_reject_mt5_ledger_mutation();

comment on table public.mt5_execution_account_sequences is
  'Service-only monotonic sequence allocator, scoped independently to each MT5 account and mode.';
comment on table public.mt5_execution_commands is
  'Shared DEMO/REAL durable MT5 command ledger. Current release only stores signed PREPARED intents; execution_authorized is constrained false and no terminal polling RPC exists.';

create or replace function public.traderwin_reserve_mt5_command_sequence(
  p_account_mode text,
  p_account_ref text
)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_sequence bigint;
begin
  if p_account_mode is null or p_account_mode not in ('DEMO','REAL')
     or p_account_ref is null
     or length(btrim(p_account_ref)) not between 1 and 160 then
    raise exception 'Invalid MT5 account mode or account reference';
  end if;

  insert into public.mt5_execution_account_sequences as current_sequence
    (account_mode, account_ref, last_sequence)
  values (p_account_mode, p_account_ref, 1)
  on conflict (account_mode, account_ref)
  do update set last_sequence = current_sequence.last_sequence + 1,
                updated_at = now()
  returning last_sequence into v_sequence;

  return v_sequence;
end;
$$;

create or replace function public.traderwin_prepare_mt5_command(
  p_command_id uuid,
  p_account_mode text,
  p_account_ref text,
  p_login bigint,
  p_broker_server text,
  p_sequence bigint,
  p_idempotency_key text,
  p_payload_digest text,
  p_payload_signature text,
  p_payload jsonb,
  p_expires_at timestamptz
)
returns public.mt5_execution_commands
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_existing public.mt5_execution_commands%rowtype;
  v_command public.mt5_execution_commands%rowtype;
  v_last_sequence bigint;
  v_last_command_sequence bigint;
begin
  if p_command_id is null
     or p_account_mode is null
     or p_account_mode not in ('DEMO','REAL')
     or p_account_ref is null
     or length(btrim(p_account_ref)) not between 1 and 160
     or p_login is null or p_login <= 0
     or p_broker_server is null
     or length(btrim(p_broker_server)) not between 1 and 160
     or p_sequence is null or p_sequence <= 0
     or p_idempotency_key is null
     or length(btrim(p_idempotency_key)) not between 1 and 200
     or p_payload_digest is null
     or p_payload_digest !~ '^[0-9a-f]{64}$'
     or p_payload_signature is null
     or length(p_payload_signature) not between 32 and 2048
     or p_payload is null or jsonb_typeof(p_payload) <> 'object'
     or p_expires_at is null
     or p_expires_at <= now()
     or p_expires_at > now() + interval '5 minutes' then
    raise exception 'Invalid or expired MT5 command envelope';
  end if;

  -- The application verifies the HMAC before calling this service-role-only RPC.
  -- Store the signed envelope digest verbatim; do not re-hash PostgreSQL's JSONB
  -- text representation because its serialization is not the JS canonical form.
  if p_payload->>'payloadDigest' is distinct from p_payload_digest
     or p_payload->>'signature' is distinct from p_payload_signature
     or p_payload->>'protocolVersion' is distinct from 'SHARED_MT5_V1'
     or p_payload->>'action' is distinct from 'PREPARE'
     or p_payload->'payload' is null
     or jsonb_typeof(p_payload->'payload') <> 'object'
     or p_payload->'payload'->>'executionAuthorized' is distinct from 'false'
     or p_payload->'payload'->>'broker' is distinct from 'MT5'
     or p_payload->'payload'->>'accountMode' is distinct from p_account_mode
     or p_payload->'payload'->>'accountRef' is distinct from p_account_ref then
    raise exception 'MT5 command must be a signed, non-executable PREPARE envelope';
  end if;

  if p_payload->>'commandId' is distinct from p_command_id::text
     or p_payload->>'accountMode' is distinct from p_account_mode
     or p_payload->>'accountRef' is distinct from p_account_ref
     or p_payload->>'login' is distinct from p_login::text
     or p_payload->>'server' is distinct from p_broker_server
     or p_payload->>'sequence' is distinct from p_sequence::text
     or p_payload->>'idempotencyKey' is distinct from p_idempotency_key then
    raise exception 'MT5 command payload identity does not match ledger columns';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    p_account_mode || ':' || p_account_ref || ':' || p_idempotency_key, 0
  ));

  select * into v_existing
    from public.mt5_execution_commands
   where account_mode = p_account_mode
     and account_ref = p_account_ref
     and idempotency_key = p_idempotency_key;

  if found then
    if v_existing.payload_digest <> p_payload_digest then
      raise exception 'MT5 idempotency key reused with a different payload digest';
    end if;
    return v_existing;
  end if;

  if exists (select 1 from public.mt5_execution_commands where command_id = p_command_id) then
    raise exception 'MT5 command ID already exists';
  end if;

  select last_sequence into v_last_sequence
    from public.mt5_execution_account_sequences
   where account_mode = p_account_mode and account_ref = p_account_ref
   for update;

  if v_last_sequence is null or p_sequence > v_last_sequence then
    raise exception 'MT5 command sequence was not reserved for this account';
  end if;

  select coalesce(max(sequence), 0) into v_last_command_sequence
    from public.mt5_execution_commands
   where account_mode = p_account_mode and account_ref = p_account_ref;
  if p_sequence <= v_last_command_sequence then
    raise exception 'MT5 command sequence must increase monotonically for this account';
  end if;

  insert into public.mt5_execution_commands (
    command_id, account_mode, account_ref, login, broker_server, sequence,
    idempotency_key, payload_digest, payload_signature, payload,
    status, execution_authorized, expires_at
  ) values (
    p_command_id, p_account_mode, p_account_ref, p_login, p_broker_server, p_sequence,
    p_idempotency_key, p_payload_digest, p_payload_signature, p_payload,
    'PREPARED', false, p_expires_at
  )
  returning * into v_command;

  insert into public.mt5_execution_command_events (
    command_id, account_mode, account_ref, event_type, payload_digest, event_data
  ) values (
    p_command_id, p_account_mode, p_account_ref, 'PREPARED', p_payload_digest,
    jsonb_build_object('sequence', p_sequence, 'expiresAt', p_expires_at)
  );

  return v_command;
end;
$$;

revoke all on function public.traderwin_reserve_mt5_command_sequence(text,text)
  from public, anon, authenticated;
revoke all on function public.traderwin_prepare_mt5_command(
  uuid,text,text,bigint,text,bigint,text,text,text,jsonb,timestamptz
) from public, anon, authenticated;
grant execute on function public.traderwin_reserve_mt5_command_sequence(text,text)
  to service_role;
grant execute on function public.traderwin_prepare_mt5_command(
  uuid,text,text,bigint,text,bigint,text,text,text,jsonb,timestamptz
) to service_role;

     or p_payload is null or jsonb_typeof(p_payload) <> 'object'
     or p_expires_at is null
     or p_expires_at <= now()
     or p_expires_at > now() + interval '5 minutes' then
    raise exception 'Invalid or expired MT5 command envelope';
  end if;

  -- The application verifies the HMAC before calling this service-role-only RPC.
  -- Store the signed envelope digest verbatim; do not re-hash PostgreSQL's JSONB
  -- text representation because its serialization is not the JS canonical form.
  if p_payload->>'payloadDigest' is distinct from p_payload_digest
     or p_payload->>'signature' is distinct from p_payload_signature
     or p_payload->>'protocolVersion' is distinct from 'SHARED_MT5_V1'
     or p_payload->>'action' is distinct from 'PREPARE'
     or p_payload->'payload' is null
     or jsonb_typeof(p_payload->'payload') <> 'object'
     or p_payload->'payload'->>'executionAuthorized' is distinct from 'false'
     or p_payload->'payload'->>'broker' is distinct from 'MT5'
     or p_payload->'payload'->>'accountMode' is distinct from p_account_mode
     or p_payload->'payload'->>'accountRef' is distinct from p_account_ref then
    raise exception 'MT5 command must be a signed, non-executable PREPARE envelope';
  end if;

  if p_payload->>'commandId' is distinct from p_command_id::text
     or p_payload->>'accountMode' is distinct from p_account_mode
     or p_payload->>'accountRef' is distinct from p_account_ref
     or p_payload->>'login' is distinct from p_login::text
     or p_payload->>'server' is distinct from p_broker_server
     or p_payload->>'sequence' is distinct from p_sequence::text
     or p_payload->>'idempotencyKey' is distinct from p_idempotency_key then
    raise exception 'MT5 command payload identity does not match ledger columns';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    p_account_mode || ':' || p_account_ref || ':' || p_idempotency_key, 0
  ));

  select * into v_existing
    from public.mt5_execution_commands
   where account_mode = p_account_mode
     and account_ref = p_account_ref
     and idempotency_key = p_idempotency_key;

  if found then
    if v_existing.payload_digest <> p_payload_digest then
      raise exception 'MT5 idempotency key reused with a different payload digest';
    end if;
    return v_existing;
  end if;

  if exists (select 1 from public.mt5_execution_commands where command_id = p_command_id) then
    raise exception 'MT5 command ID already exists';
  end if;

  select last_sequence into v_last_sequence
    from public.mt5_execution_account_sequences
   where account_mode = p_account_mode and account_ref = p_account_ref
   for update;

  if v_last_sequence is null or p_sequence > v_last_sequence then
    raise exception 'MT5 command sequence was not reserved for this account';
  end if;

  select coalesce(max(sequence), 0) into v_last_command_sequence
    from public.mt5_execution_commands
   where account_mode = p_account_mode and account_ref = p_account_ref;
  if p_sequence <= v_last_command_sequence then
    raise exception 'MT5 command sequence must increase monotonically for this account';
  end if;

  insert into public.mt5_execution_commands (
    command_id, account_mode, account_ref, login, broker_server, sequence,
    idempotency_key, payload_digest, payload_signature, payload,
    status, execution_authorized, expires_at
  ) values (
    p_command_id, p_account_mode, p_account_ref, p_login, p_broker_server, p_sequence,
    p_idempotency_key, p_payload_digest, p_payload_signature, p_payload,
    'PREPARED', false, p_expires_at
  )
  returning * into v_command;

  insert into public.mt5_execution_command_events (
    command_id, account_mode, account_ref, event_type, payload_digest, event_data
  ) values (
    p_command_id, p_account_mode, p_account_ref, 'PREPARED', p_payload_digest,
    jsonb_build_object('sequence', p_sequence, 'expiresAt', p_expires_at)
  );

  return v_command;
end;
$$;

revoke all on function public.traderwin_reserve_mt5_command_sequence(text,text)
  from public, anon, authenticated;
revoke all on function public.traderwin_prepare_mt5_command(
  uuid,text,text,bigint,text,bigint,text,text,text,jsonb,timestamptz
) from public, anon, authenticated;
grant execute on function public.traderwin_reserve_mt5_command_sequence(text,text)
  to service_role;
grant execute on function public.traderwin_prepare_mt5_command(
  uuid,text,text,bigint,text,bigint,text,text,text,jsonb,timestamptz
) to service_role;
),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  status text not null default 'PREPARED'
    check (status in ('PREPARED','QUEUED','CLAIMED','SUBMITTING','UNKNOWN',
      'ACCEPTED','PARTIALLY_FILLED','FILLED','REJECTED','CANCELLED','EXPIRED')),
  execution_authorized boolean not null default false check (execution_authorized = false),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  updated_at timestamptz not null default now(),
  unique (account_mode, account_ref, idempotency_key),
  unique (account_mode, account_ref, sequence),
  check (expires_at > created_at)
);

create index if not exists mt5_execution_commands_account_status_idx
  on public.mt5_execution_commands(account_mode, account_ref, status, sequence);

-- Append-only evidence that a signed preparation was durably recorded.
-- This first release intentionally records PREPARED only; no claim/submit event exists.
create table if not exists public.mt5_execution_command_events (
  event_id bigint generated always as identity primary key,
  command_id uuid not null references public.mt5_execution_commands(command_id) on delete restrict,
  account_mode text not null check (account_mode in ('DEMO','REAL')),
  account_ref text not null check (length(btrim(account_ref)) between 1 and 160),
  event_type text not null check (event_type = 'PREPARED'),
  payload_digest text not null check (payload_digest ~ '^[0-9a-f]{64}$'),
  event_data jsonb not null default '{}'::jsonb check (jsonb_typeof(event_data) = 'object'),
  created_at timestamptz not null default now(),
  unique (command_id, event_type)
);

alter table public.mt5_execution_account_sequences enable row level security;
alter table public.mt5_execution_commands enable row level security;
alter table public.mt5_execution_command_events enable row level security;
revoke all on public.mt5_execution_account_sequences from public, anon, authenticated;
revoke all on public.mt5_execution_commands from public, anon, authenticated;
revoke all on public.mt5_execution_command_events from public, anon, authenticated;
grant select on public.mt5_execution_account_sequences to service_role;
grant select on public.mt5_execution_commands to service_role;
grant select on public.mt5_execution_command_events to service_role;

comment on table public.mt5_execution_command_events is
  'Append-only audit evidence for signed PREPARED commands. No submit/claim event is currently supported.';

create or replace function public.traderwin_reject_mt5_ledger_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $mt5_guard$
begin
  raise exception 'MT5 PREPARE ledger rows are immutable; transition RPC is not implemented';
end;
$mt5_guard$;

drop trigger if exists mt5_execution_commands_immutable on public.mt5_execution_commands;
create trigger mt5_execution_commands_immutable
  before update or delete on public.mt5_execution_commands
  for each row execute function public.traderwin_reject_mt5_ledger_mutation();

drop trigger if exists mt5_execution_command_events_append_only on public.mt5_execution_command_events;
create trigger mt5_execution_command_events_append_only
  before update or delete on public.mt5_execution_command_events
  for each row execute function public.traderwin_reject_mt5_ledger_mutation();

comment on table public.mt5_execution_account_sequences is
  'Service-only monotonic sequence allocator, scoped independently to each MT5 account and mode.';
comment on table public.mt5_execution_commands is
  'Shared DEMO/REAL durable MT5 command ledger. Current release only stores signed PREPARED intents; execution_authorized is constrained false and no terminal polling RPC exists.';

create or replace function public.traderwin_reserve_mt5_command_sequence(
  p_account_mode text,
  p_account_ref text
)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_sequence bigint;
begin
  if p_account_mode is null or p_account_mode not in ('DEMO','REAL')
     or p_account_ref is null
     or length(btrim(p_account_ref)) not between 1 and 160 then
    raise exception 'Invalid MT5 account mode or account reference';
  end if;

  insert into public.mt5_execution_account_sequences as current_sequence
    (account_mode, account_ref, last_sequence)
  values (p_account_mode, p_account_ref, 1)
  on conflict (account_mode, account_ref)
  do update set last_sequence = current_sequence.last_sequence + 1,
                updated_at = now()
  returning last_sequence into v_sequence;

  return v_sequence;
end;
$$;

create or replace function public.traderwin_prepare_mt5_command(
  p_command_id uuid,
  p_account_mode text,
  p_account_ref text,
  p_login bigint,
  p_broker_server text,
  p_sequence bigint,
  p_idempotency_key text,
  p_payload_digest text,
  p_payload_signature text,
  p_payload jsonb,
  p_expires_at timestamptz
)
returns public.mt5_execution_commands
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_existing public.mt5_execution_commands%rowtype;
  v_command public.mt5_execution_commands%rowtype;
  v_last_sequence bigint;
  v_last_command_sequence bigint;
begin
  if p_command_id is null
     or p_account_mode is null
     or p_account_mode not in ('DEMO','REAL')
     or p_account_ref is null
     or length(btrim(p_account_ref)) not between 1 and 160
     or p_login is null or p_login <= 0
     or p_broker_server is null
     or length(btrim(p_broker_server)) not between 1 and 160
     or p_sequence is null or p_sequence <= 0
     or p_idempotency_key is null
     or length(btrim(p_idempotency_key)) not between 1 and 200
     or p_payload_digest is null
     or p_payload_digest !~ '^[0-9a-f]{64}$'
     or p_payload_signature is null
     or length(p_payload_signature) not between 32 and 2048
     or p_payload is null or jsonb_typeof(p_payload) <> 'object'
     or p_expires_at is null
     or p_expires_at <= now()
     or p_expires_at > now() + interval '5 minutes' then
    raise exception 'Invalid or expired MT5 command envelope';
  end if;

  -- The application verifies the HMAC before calling this service-role-only RPC.
  -- Store the signed envelope digest verbatim; do not re-hash PostgreSQL's JSONB
  -- text representation because its serialization is not the JS canonical form.
  if p_payload->>'payloadDigest' is distinct from p_payload_digest
     or p_payload->>'signature' is distinct from p_payload_signature
     or p_payload->>'protocolVersion' is distinct from 'SHARED_MT5_V1'
     or p_payload->>'action' is distinct from 'PREPARE'
     or p_payload->'payload' is null
     or jsonb_typeof(p_payload->'payload') <> 'object'
     or p_payload->'payload'->>'executionAuthorized' is distinct from 'false'
     or p_payload->'payload'->>'broker' is distinct from 'MT5'
     or p_payload->'payload'->>'accountMode' is distinct from p_account_mode
     or p_payload->'payload'->>'accountRef' is distinct from p_account_ref then
    raise exception 'MT5 command must be a signed, non-executable PREPARE envelope';
  end if;

  if p_payload->>'commandId' is distinct from p_command_id::text
     or p_payload->>'accountMode' is distinct from p_account_mode
     or p_payload->>'accountRef' is distinct from p_account_ref
     or p_payload->>'login' is distinct from p_login::text
     or p_payload->>'server' is distinct from p_broker_server
     or p_payload->>'sequence' is distinct from p_sequence::text
     or p_payload->>'idempotencyKey' is distinct from p_idempotency_key then
    raise exception 'MT5 command payload identity does not match ledger columns';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    p_account_mode || ':' || p_account_ref || ':' || p_idempotency_key, 0
  ));

  select * into v_existing
    from public.mt5_execution_commands
   where account_mode = p_account_mode
     and account_ref = p_account_ref
     and idempotency_key = p_idempotency_key;

  if found then
    if v_existing.payload_digest <> p_payload_digest then
      raise exception 'MT5 idempotency key reused with a different payload digest';
    end if;
    return v_existing;
  end if;

  if exists (select 1 from public.mt5_execution_commands where command_id = p_command_id) then
    raise exception 'MT5 command ID already exists';
  end if;

  select last_sequence into v_last_sequence
    from public.mt5_execution_account_sequences
   where account_mode = p_account_mode and account_ref = p_account_ref
   for update;

  if v_last_sequence is null or p_sequence > v_last_sequence then
    raise exception 'MT5 command sequence was not reserved for this account';
  end if;

  select coalesce(max(sequence), 0) into v_last_command_sequence
    from public.mt5_execution_commands
   where account_mode = p_account_mode and account_ref = p_account_ref;
  if p_sequence <= v_last_command_sequence then
    raise exception 'MT5 command sequence must increase monotonically for this account';
  end if;

  insert into public.mt5_execution_commands (
    command_id, account_mode, account_ref, login, broker_server, sequence,
    idempotency_key, payload_digest, payload_signature, payload,
    status, execution_authorized, expires_at
  ) values (
    p_command_id, p_account_mode, p_account_ref, p_login, p_broker_server, p_sequence,
    p_idempotency_key, p_payload_digest, p_payload_signature, p_payload,
    'PREPARED', false, p_expires_at
  )
  returning * into v_command;

  insert into public.mt5_execution_command_events (
    command_id, account_mode, account_ref, event_type, payload_digest, event_data
  ) values (
    p_command_id, p_account_mode, p_account_ref, 'PREPARED', p_payload_digest,
    jsonb_build_object('sequence', p_sequence, 'expiresAt', p_expires_at)
  );

  return v_command;
end;
$$;

revoke all on function public.traderwin_reserve_mt5_command_sequence(text,text)
  from public, anon, authenticated;
revoke all on function public.traderwin_prepare_mt5_command(
  uuid,text,text,bigint,text,bigint,text,text,text,jsonb,timestamptz
) from public, anon, authenticated;
grant execute on function public.traderwin_reserve_mt5_command_sequence(text,text)
  to service_role;
grant execute on function public.traderwin_prepare_mt5_command(
  uuid,text,text,bigint,text,bigint,text,text,text,jsonb,timestamptz
) to service_role;
