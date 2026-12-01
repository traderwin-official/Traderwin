-- Disposable production-shape bootstrap for broker and prop-firm migration tests.
create extension if not exists pgcrypto;
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema if not exists auth;
create table auth.users (id uuid primary key);
create or replace function auth.uid()
returns uuid language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

create table public.broker_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  broker text not null,
  account_mode text not null check (account_mode in ('DEMO','REAL')),
  account_identifier_masked text,
  connection_status text not null check (connection_status in ('PENDING','CONNECTED','DISCONNECTED','ERROR')),
  last_verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint broker_connections_broker_check check (broker in ('DERIV','MT5')),
  constraint broker_connections_user_id_broker_account_mode_key unique (user_id,broker,account_mode)
);
create table public.bot_emergency_controls (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  account_mode text not null check (account_mode in ('DEMO','REAL')),
  broker text not null check (broker in ('DERIV','MT5')),
  broker_account_ref text,
  kill_switch_active boolean not null default false,
  reason text,
  changed_at timestamptz not null default now()
);
grant select, insert, update, delete on public.broker_connections to authenticated, service_role;
grant select, insert, update, delete on public.bot_emergency_controls to authenticated, service_role;
grant usage on schema auth to authenticated, service_role;
grant execute on function auth.uid() to authenticated, service_role;
insert into auth.users(id) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
insert into public.broker_connections(user_id,broker,account_mode,account_identifier_masked,connection_status,last_verified_at)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','DERIV','REAL','****1234','CONNECTED','2026-11-30T10:00:00Z');
insert into public.bot_emergency_controls(user_id,account_mode,broker,kill_switch_active)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','REAL','MT5',false);
