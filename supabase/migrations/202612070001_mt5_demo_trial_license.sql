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

create unique index if not exists bot_licenses_one_demo_trial_per_mt5_account_uidx
  on public.bot_licenses(bound_mt5_login, bound_mt5_server)
  where product_code='MT5_DEMO_TRIAL' and bound_mt5_login is not null and bound_mt5_server is not null;
