-- Member-submitted broker setup requests. These are requests only, never verified connections.
begin;

create table if not exists public.broker_connection_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  broker_brand text not null check (char_length(broker_brand) between 2 and 80),
  adapter_code text not null check (adapter_code ~ '^[A-Z][A-Z0-9_]{1,31}$'),
  transport text not null check (transport in ('MT4','MT5','API','FIX')),
  account_mode text not null check (account_mode in ('DEMO','REAL')),
  server_name text not null default '' check (char_length(server_name) <= 120),
  status text not null default 'REQUESTED'
    check (status in ('REQUESTED','REVIEWING','NEEDS_BRIDGE','REJECTED','CANCELLED')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, adapter_code, account_mode, server_name)
);

alter table public.broker_connection_requests enable row level security;
drop policy if exists "Users read own broker connection requests" on public.broker_connection_requests;
create policy "Users read own broker connection requests"
  on public.broker_connection_requests for select to authenticated
  using (auth.uid() = user_id);

revoke all on public.broker_connection_requests from anon, authenticated;
grant select on public.broker_connection_requests to authenticated;
grant all on public.broker_connection_requests to service_role;

comment on table public.broker_connection_requests is
  'User setup requests only. No passwords, API tokens or broker credentials are accepted. A request never marks a broker account connected or verified.';

commit;
