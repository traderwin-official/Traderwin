-- Young Tiger Prop Desk initial persistence model.
-- Review and apply only to a dedicated Supabase project after Auth/RLS review.
create table if not exists public.prop_desk_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  firm_name text not null check (char_length(firm_name) between 2 and 80),
  program_name text,
  account_mode text not null check (account_mode in ('DEMO','REAL')),
  transport text not null check (transport in ('MT4','MT5','API','FIX')),
  broker_server text,
  account_size numeric(18,2) check (account_size is null or account_size > 0),
  challenge_progress numeric(6,3) not null default 0 check (challenge_progress between 0 and 100),
  challenge_target_pct numeric(6,3) check (challenge_target_pct is null or challenge_target_pct > 0),
  minimum_trading_days integer check (minimum_trading_days is null or minimum_trading_days between 0 and 365),
  completed_trading_days integer not null default 0 check (completed_trading_days between 0 and 365),
  profit_split_pct numeric(6,3) check (profit_split_pct is null or profit_split_pct between 0 and 100),
  connection_state text not null default 'NOT_CONNECTED' check (connection_state in ('NOT_CONNECTED','REQUESTED','PENDING_VERIFICATION','VERIFIED','REJECTED')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id,user_id)
);
create table if not exists public.prop_desk_rule_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid not null references public.prop_desk_accounts(id) on delete cascade,
  rules_version text not null,
  source_reference text not null,
  verified_by uuid references auth.users(id),
  verified_at timestamptz,
  max_daily_loss_pct numeric(7,4) not null check (max_daily_loss_pct > 0 and max_daily_loss_pct <= 100),
  daily_loss_basis text not null check (daily_loss_basis in ('START_OF_DAY_BALANCE','START_OF_DAY_EQUITY')),
  max_overall_loss_pct numeric(7,4) not null check (max_overall_loss_pct > 0 and max_overall_loss_pct <= 100),
  overall_loss_basis text not null check (overall_loss_basis in ('INITIAL_BALANCE','HIGH_WATER_EQUITY')),
  max_risk_per_trade_pct numeric(7,4) not null check (max_risk_per_trade_pct > 0 and max_risk_per_trade_pct <= 100),
  max_total_open_risk_pct numeric(7,4) not null check (max_total_open_risk_pct > 0 and max_total_open_risk_pct <= 100),
  max_open_positions integer not null check (max_open_positions between 1 and 100),
  allow_eas boolean not null,
  allow_scalping boolean not null,
  allow_news_trading boolean not null,
  allow_weekend_holding boolean not null,
  created_at timestamptz not null default now(),
  unique (account_id, rules_version),
  foreign key (account_id,user_id) references public.prop_desk_accounts(id,user_id) on delete cascade
);
create index if not exists prop_desk_accounts_user_idx on public.prop_desk_accounts(user_id,created_at desc);
create index if not exists prop_desk_rules_user_idx on public.prop_desk_rule_profiles(user_id,account_id);
alter table public.prop_desk_accounts enable row level security;
alter table public.prop_desk_rule_profiles enable row level security;
create policy "members read own prop desk accounts" on public.prop_desk_accounts for select using (auth.uid()=user_id);
create policy "members create own prop desk accounts" on public.prop_desk_accounts for insert with check (auth.uid()=user_id and connection_state='NOT_CONNECTED');
create policy "members update own unverified prop desk accounts" on public.prop_desk_accounts for update using (auth.uid()=user_id and connection_state in ('NOT_CONNECTED','REQUESTED','REJECTED')) with check (auth.uid()=user_id and connection_state in ('NOT_CONNECTED','REQUESTED','REJECTED'));
create policy "members delete own unverified prop desk accounts" on public.prop_desk_accounts for delete using (auth.uid()=user_id and connection_state in ('NOT_CONNECTED','REQUESTED','REJECTED'));
create policy "members read own prop desk rules" on public.prop_desk_rule_profiles for select using (auth.uid()=user_id);
create policy "members create own prop desk rules" on public.prop_desk_rule_profiles for insert with check (auth.uid()=user_id and verified_at is null and verified_by is null and exists (select 1 from public.prop_desk_accounts a where a.id=account_id and a.user_id=auth.uid()));
create policy "members update own unverified prop desk rules" on public.prop_desk_rule_profiles for update using (auth.uid()=user_id and verified_at is null) with check (auth.uid()=user_id and verified_at is null and verified_by is null);
create policy "members delete own unverified prop desk rules" on public.prop_desk_rule_profiles for delete using (auth.uid()=user_id and verified_at is null);

create table if not exists public.prop_desk_payouts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_id uuid not null,
  amount numeric(18,2) not null check (amount > 0),
  currency text not null default 'USD' check (currency='USD'),
  status text not null check (status in ('REQUESTED','APPROVED','PAID','REJECTED')),
  payout_date date not null,
  reference_note text,
  created_at timestamptz not null default now(),
  foreign key (account_id,user_id) references public.prop_desk_accounts(id,user_id) on delete cascade
);
create index if not exists prop_desk_payouts_user_idx on public.prop_desk_payouts(user_id,payout_date desc);
alter table public.prop_desk_payouts enable row level security;
create policy "members read own prop desk payouts" on public.prop_desk_payouts for select using (auth.uid()=user_id);
create policy "members create own prop desk payout records" on public.prop_desk_payouts for insert with check (auth.uid()=user_id and exists (select 1 from public.prop_desk_accounts a where a.id=account_id and a.user_id=auth.uid()));
create policy "members update own prop desk payout records" on public.prop_desk_payouts for update using (auth.uid()=user_id) with check (auth.uid()=user_id and exists (select 1 from public.prop_desk_accounts a where a.id=account_id and a.user_id=auth.uid()));
create policy "members delete own prop desk payout records" on public.prop_desk_payouts for delete using (auth.uid()=user_id);
