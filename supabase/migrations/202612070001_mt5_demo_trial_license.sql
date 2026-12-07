-- Internal, time-limited MT5 DEMO trial product. It is not exposed in the paid shop.
insert into public.bot_products
  (product_code, product_name, broker, license_type, description, active, price_usd)
values
  ('MT5_DEMO_TRIAL', 'TIGER SCHEME AI BOT — DEMO Trial', 'MT5', 'MONTHLY',
   'Internal, time-limited evaluation licence for one compatible MT5 DEMO account. Not for REAL trading.', false, null)
on conflict (product_code) do update
set product_name=excluded.product_name,
    broker=excluded.broker,
    license_type=excluded.license_type,
    description=excluded.description,
    active=false,
    price_usd=null;

create table if not exists public.bot_demo_trial_claims (
  id uuid primary key default gen_random_uuid(),
  mt5_login text not null,
  mt5_server text not null,
  license_id uuid not null unique references public.bot_licenses(id) on delete cascade,
  issued_at timestamptz not null default now(),
  unique (mt5_login, mt5_server)
);

alter table public.bot_demo_trial_claims enable row level security;
revoke all on public.bot_demo_trial_claims from public, anon, authenticated;
grant all on public.bot_demo_trial_claims to service_role;
