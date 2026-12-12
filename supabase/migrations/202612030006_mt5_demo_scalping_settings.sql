-- Owner-scoped settings for the broker-connected MT5 DEMO scalper.
-- This stores the user's requested lot size only; it cannot start execution.
create table if not exists public.mt5_demo_scalping_settings (
  account_ref text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  account_mode text not null default 'DEMO' check (account_mode = 'DEMO'),
  symbol text not null default 'XAUUSD' check (symbol = 'XAUUSD'),
  lot_size numeric(16,8) not null check (
    lot_size >= 0.00000001 and lot_size <= 100
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (account_ref, user_id, account_mode)
    references public.mt5_terminal_bindings(account_ref, user_id, account_mode)
    on delete cascade
);
alter table public.mt5_demo_scalping_settings enable row level security;
revoke all on public.mt5_demo_scalping_settings from public, anon, authenticated;
grant select, insert, update on public.mt5_demo_scalping_settings to service_role;
comment on table public.mt5_demo_scalping_settings is
  'Owner-bound MT5 DEMO scalping preferences. Lot size is configuration only and never authorizes broker execution.';
