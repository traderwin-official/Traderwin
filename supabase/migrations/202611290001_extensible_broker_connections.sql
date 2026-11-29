-- Extensible broker connection metadata. Additive and safe for existing DERIV/MT5 rows.
-- This expands connection identity only; it does not create a live broker transport
-- or authorize any broker orders.
begin;

alter table public.broker_connections
  add column if not exists broker_brand text,
  add column if not exists transport text,
  add column if not exists server_name text,
  add column if not exists account_currency text,
  add column if not exists last_verified_at timestamptz,
  add column if not exists capabilities jsonb not null default '{}'::jsonb;

-- Preserve existing records while assigning their known transport.
update public.broker_connections
   set transport = case
     when provider = 'MT5' then 'MT5'
     when provider = 'DERIV' then 'API'
     else transport
   end
 where transport is null;

-- Replace only CHECK constraints that validate the provider column. This handles
-- installations where the constraint name differs, without touching unrelated checks.
do $$
declare
  v_constraint record;
  v_attnum smallint;
begin
  select attnum into v_attnum
    from pg_attribute
   where attrelid = 'public.broker_connections'::regclass
     and attname = 'provider'
     and not attisdropped;

  if v_attnum is null then
    raise exception 'broker_connections.provider column is required';
  end if;

  for v_constraint in
    select c.conname
      from pg_constraint c
     where c.conrelid = 'public.broker_connections'::regclass
       and c.contype = 'c'
       and array_length(c.conkey, 1) = 1
       and v_attnum = any(c.conkey)
  loop
    execute format('alter table public.broker_connections drop constraint %I',v_constraint.conname);
  end loop;
end $$;

alter table public.broker_connections
  add constraint broker_connections_provider_code_check
  check (provider ~ '^[A-Z][A-Z0-9_]{1,31});

alter table public.broker_connections
  add constraint broker_connections_transport_check
  check (transport is null or transport in ('MT4','MT5','API','FIX'));

alter table public.broker_connections
  add constraint broker_connections_capabilities_object_check
  check (jsonb_typeof(capabilities) = 'object');

create index if not exists broker_connections_user_status_idx
  on public.broker_connections(user_id,connection_status,updated_at desc);

comment on column public.broker_connections.provider is
  'Normalized adapter code such as DERIV, MT5, EXNESS_MT5, FXPRO_MT4 or JUSTMARKETS_MT5. Registration does not imply connectivity.';
comment on column public.broker_connections.broker_brand is
  'Display brand supplied by the verified server-side connection flow; never use this label as proof of broker identity.';
comment on column public.broker_connections.transport is
  'Connection transport: MT4, MT5, official API or FIX. Each requires a concrete server-side adapter.';
comment on column public.broker_connections.server_name is
  'Broker trading-server identifier returned by verified account discovery. Not a credential.';
comment on column public.broker_connections.capabilities is
  'Server-verified non-secret capabilities such as supported order types and instruments.';

-- Emergency-stop identity uses the same normalized adapter code. This does not
-- create a new execution adapter; it only lets existing fail-safe controls be
-- keyed to a future, explicitly registered broker connection.
do $$
declare
  v_constraint record;
  v_attnum smallint;
begin
  if to_regclass('public.bot_emergency_controls') is not null then
    select attnum into v_attnum from pg_attribute
     where attrelid = 'public.bot_emergency_controls'::regclass
       and attname = 'broker' and not attisdropped;

    if v_attnum is null then
      raise exception 'bot_emergency_controls.broker column is required';
    end if;

    for v_constraint in
      select c.conname from pg_constraint c
       where c.conrelid = 'public.bot_emergency_controls'::regclass
         and c.contype = 'c'
         and array_length(c.conkey, 1) = 1
         and v_attnum = any(c.conkey)
    loop
      execute format('alter table public.bot_emergency_controls drop constraint %I',v_constraint.conname);
    end loop;

    alter table public.bot_emergency_controls
      add constraint bot_emergency_controls_broker_code_check
      check (broker ~ '^[A-Z][A-Z0-9_]{0,31}$');
  end if;
end $$;

commit;
);

alter table public.broker_connections
  add constraint broker_connections_transport_check
  check (transport is null or transport in ('MT4','MT5','API','FIX'));

alter table public.broker_connections
  add constraint broker_connections_capabilities_object_check
  check (jsonb_typeof(capabilities) = 'object');

create index if not exists broker_connections_user_status_idx
  on public.broker_connections(user_id,connection_status,updated_at desc);

comment on column public.broker_connections.provider is
  'Normalized adapter code such as DERIV, MT5, EXNESS_MT5, FXPRO_MT4 or JUSTMARKETS_MT5. Registration does not imply connectivity.';
comment on column public.broker_connections.broker_brand is
  'Display brand supplied by the verified server-side connection flow; never use this label as proof of broker identity.';
comment on column public.broker_connections.transport is
  'Connection transport: MT4, MT5, official API or FIX. Each requires a concrete server-side adapter.';
comment on column public.broker_connections.server_name is
  'Broker trading-server identifier returned by verified account discovery. Not a credential.';
comment on column public.broker_connections.capabilities is
  'Server-verified non-secret capabilities such as supported order types and instruments.';

-- Emergency-stop identity uses the same normalized adapter code. This does not
-- create a new execution adapter; it only lets existing fail-safe controls be
-- keyed to a future, explicitly registered broker connection.
do $$
declare
  v_constraint record;
  v_attnum smallint;
begin
  if to_regclass('public.bot_emergency_controls') is not null then
    select attnum into v_attnum from pg_attribute
     where attrelid = 'public.bot_emergency_controls'::regclass
       and attname = 'broker' and not attisdropped;

    if v_attnum is null then
      raise exception 'bot_emergency_controls.broker column is required';
    end if;

    for v_constraint in
      select c.conname from pg_constraint c
       where c.conrelid = 'public.bot_emergency_controls'::regclass
         and c.contype = 'c'
         and array_length(c.conkey, 1) = 1
         and v_attnum = any(c.conkey)
    loop
      execute format('alter table public.bot_emergency_controls drop constraint %I',v_constraint.conname);
    end loop;

    alter table public.bot_emergency_controls
      add constraint bot_emergency_controls_broker_code_check
      check (broker ~ '^[A-Z][A-Z0-9_]{1,31});
  end if;
end $$;

commit;
);
  end if;
end $$;

commit;
