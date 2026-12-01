-- Short-lived, server-owned authorization records for the protected REAL account path.
-- Browser clients cannot create, update, or read these records directly.
create table if not exists public.real_trading_authorizations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  broker text not null,
  account_ref text not null,
  status text not null default 'REVOKED' check (status in ('ACTIVE','REVOKED','EXPIRED')),
  subscription_id uuid references public.user_subscriptions(id) on delete set null,
  user_confirmed_at timestamptz,
  connection_verified_at timestamptz,
  authorized_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(user_id, broker, account_ref),
  check (broker ~ '^[A-Z][A-Z0-9_]{1,31}$'),
  check (
    status <> 'ACTIVE' or
    (user_confirmed_at is not null and connection_verified_at is not null and
     authorized_at is not null and expires_at is not null and
     expires_at > authorized_at and expires_at <= authorized_at + interval '15 minutes')
  )
);
create index if not exists real_trading_authorizations_active_idx
  on public.real_trading_authorizations(user_id, broker, account_ref, expires_at desc)
  where status = 'ACTIVE';

alter table public.real_trading_authorizations enable row level security;
revoke all on public.real_trading_authorizations from anon, authenticated;
comment on table public.real_trading_authorizations is
  'Server-owned short-lived REAL trading consent. Browser clients have no direct access; trusted API handlers validate profile, paid membership and fresh broker verification before writing.';
