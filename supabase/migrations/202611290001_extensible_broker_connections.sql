-- Expand the production legacy broker_connections schema without discarding
-- its existing broker/account_mode/account_identifier_masked fields.
-- Canonical aliases keep older handlers and the new broker-neutral adapters aligned.
begin;

alter table public.broker_connections
  add column if not exists provider text,
  add column if not exists external_account_id text,
  add column if not exists account_label text,
  add column if not exists verified_at timestamptz,
  add column if not exists broker_brand text,
  add column if not exists transport text,
  add column if not exists server_name text,
  add column if not exists account_currency text,
  add column if not exists capabilities jsonb not null default '{}'::jsonb;

update public.broker_connections
   set broker = upper(broker),
       provider = upper(coalesce(nullif(provider, ''), upper(broker))),
       broker_brand = coalesce(nullif(broker_brand, ''), upper(broker)),
       verified_at = coalesce(verified_at, last_verified_at),
       transport = coalesce(transport, case
         when upper(broker) = 'DERIV' then 'API'
         when upper(broker) = 'MT5' then 'MT5'
         else null
       end)
 where provider is null or provider = '' or broker_brand is null or
       transport is null or verified_at is null;

do $$
begin
  if exists (
    select 1 from public.broker_connections
     where upper(provider) <> upper(broker)
  ) then
    raise exception 'broker_connections contains conflicting legacy broker/provider identities; reconcile these rows before applying the adapter migration';
  end if;
end $$;

alter table public.broker_connections
  alter column provider set not null;

-- Remove legacy single-broker and provider allow-list checks, while retaining
-- account_mode and connection_status constraints.
do $$
declare
  c record;
  broker_att smallint;
  provider_att smallint;
begin
  select attnum into broker_att from pg_attribute
   where attrelid = 'public.broker_connections'::regclass
     and attname = 'broker' and not attisdropped;
  select attnum into provider_att from pg_attribute
   where attrelid = 'public.broker_connections'::regclass
     and attname = 'provider' and not attisdropped;
  for c in
    select conname from pg_constraint
     where conrelid = 'public.broker_connections'::regclass
       and contype = 'c'
       and (
         broker_att = any(conkey)
         or provider_att = any(conkey)
       )
  loop
    execute format('alter table public.broker_connections drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.broker_connections
  add constraint broker_connections_broker_code_check
    check (broker ~ '^[A-Z][A-Z0-9_]{1,31}$'),
  add constraint broker_connections_provider_code_check
    check (provider ~ '^[A-Z][A-Z0-9_]{1,31}$'),
  add constraint broker_connections_transport_check
    check (transport is null or transport in ('MT4','MT5','API','FIX')),
  add constraint broker_connections_capabilities_object_check
    check (jsonb_typeof(capabilities) = 'object');

-- Older deployments allowed only one account per user/broker/mode. Replace
-- that restriction with exact account identity so multiple accounts can coexist.
do $$
declare
  c record;
  user_att smallint;
  broker_att smallint;
  mode_att smallint;
begin
  select attnum into user_att from pg_attribute
   where attrelid = 'public.broker_connections'::regclass and attname = 'user_id' and not attisdropped;
  select attnum into broker_att from pg_attribute
   where attrelid = 'public.broker_connections'::regclass and attname = 'broker' and not attisdropped;
  select attnum into mode_att from pg_attribute
   where attrelid = 'public.broker_connections'::regclass and attname = 'account_mode' and not attisdropped;
  for c in
    select conname from pg_constraint
     where conrelid = 'public.broker_connections'::regclass
       and contype = 'u' and conkey = array[user_att, broker_att, mode_att]::smallint[]
  loop
    execute format('alter table public.broker_connections drop constraint %I', c.conname);
  end loop;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.broker_connections'::regclass
       and conname = 'broker_connections_user_provider_account_uidx'
  ) then
    alter table public.broker_connections
      add constraint broker_connections_user_provider_account_uidx
      unique (user_id, provider, external_account_id);
  end if;
end $$;

-- Keep legacy broker and canonical provider values synchronized for older
-- routes which still write broker and newer routes which write provider.
create or replace function public.sync_broker_connection_identity()
returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if new.broker is distinct from old.broker
       and new.provider is not distinct from old.provider then
      new.provider := upper(new.broker);
    elsif new.provider is distinct from old.provider
       and new.broker is not distinct from old.broker then
      new.broker := upper(new.provider);
    end if;
  end if;
  if new.provider is null or new.provider = '' then
    new.provider := upper(new.broker);
  end if;
  if new.broker is null or new.broker = '' then
    new.broker := upper(new.provider);
  end if;
  if upper(new.provider) <> upper(new.broker) then
    raise exception 'broker/provider identity mismatch';
  end if;
  new.provider := upper(new.provider);
  new.broker := upper(new.broker);
  return new;
end;
$$;

drop trigger if exists broker_connections_sync_identity on public.broker_connections;
create trigger broker_connections_sync_identity
before insert or update of broker, provider on public.broker_connections
for each row execute function public.sync_broker_connection_identity();

create index if not exists broker_connections_user_status_idx
  on public.broker_connections(user_id, connection_status, updated_at desc);

comment on column public.broker_connections.provider is
  'Canonical adapter code (DERIV, MT5, EXNESS_MT5, FXPRO_MT4, JUSTMARKETS_MT5, etc.); a code is not proof that an adapter is provisioned.';
comment on column public.broker_connections.external_account_id is
  'Exact non-secret broker account reference returned by a trusted broker verification flow.';
comment on column public.broker_connections.account_identifier_masked is
  'Legacy display-only masked identifier. Never use it for account identity or authorization.';
comment on column public.broker_connections.transport is
  'Connection transport: MT4, MT5, official API or FIX. Each requires a concrete server-side adapter.';
comment on column public.broker_connections.capabilities is
  'Server-verified non-secret capabilities. Browser input is never authoritative.';

-- Keep all broker identity and verification metadata server-owned, including
-- the newly added aliases. Authenticated members retain read-only visibility.
revoke insert, update, delete on table public.broker_connections from anon, authenticated;
revoke insert (
  user_id, broker, provider, external_account_id, account_label, account_mode,
  broker_brand, transport, server_name, account_currency, verified_at,
  last_verified_at, capabilities, connection_status
) on table public.broker_connections from anon, authenticated;
revoke update (
  broker, provider, external_account_id, account_label, account_mode,
  broker_brand, transport, server_name, account_currency, verified_at,
  last_verified_at, capabilities, connection_status
) on table public.broker_connections from anon, authenticated;
grant select on table public.broker_connections to authenticated;

-- Emergency controls also need broker-neutral adapter codes.
do $$
declare
  c record;
  broker_att smallint;
begin
  if to_regclass('public.bot_emergency_controls') is not null then
    select attnum into broker_att from pg_attribute
     where attrelid = 'public.bot_emergency_controls'::regclass
       and attname = 'broker' and not attisdropped;
    if broker_att is not null then
      execute 'update public.bot_emergency_controls set broker = upper(broker)';
      for c in
        select conname from pg_constraint
         where conrelid = 'public.bot_emergency_controls'::regclass
           and contype = 'c' and broker_att = any(conkey)
      loop
        execute format('alter table public.bot_emergency_controls drop constraint %I', c.conname);
      end loop;
      alter table public.bot_emergency_controls
        add constraint bot_emergency_controls_broker_code_check
        check (broker ~ '^[A-Z][A-Z0-9_]{1,31}$');
    end if;
  end if;
end $$;

commit;
