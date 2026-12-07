-- Distinguish internal trial grants from paid M-Pesa orders without pretending a payment occurred.
alter table public.bot_license_orders drop constraint if exists bot_license_orders_payment_method_check;
alter table public.bot_license_orders add constraint bot_license_orders_payment_method_check
  check (payment_method in ('MPESA','DEMO_TRIAL'));
