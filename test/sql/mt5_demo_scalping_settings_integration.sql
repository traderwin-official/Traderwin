-- Disposable PostgreSQL integration test for owner-scoped MT5 DEMO settings.
-- Run after demo_migration_bootstrap.sql, MT5 command queue migration and
-- 202612030006_mt5_demo_scalping_settings.sql.

insert into auth.users(id) values
  ('00000000-0000-4000-8000-000000000086'),
  ('00000000-0000-4000-8000-000000000087')
on conflict (id) do nothing;

insert into public.mt5_terminal_bindings(
  account_ref,user_id,account_mode,broker_login,broker_server,connection_status
) values
  ('mt5-settings-demo-086','00000000-0000-4000-8000-000000000086','DEMO','12345086','Broker-Demo','CONNECTED'),
  ('mt5-settings-demo-087','00000000-0000-4000-8000-000000000087','DEMO','12345087','Broker-Demo','CONNECTED'),
  ('mt5-settings-real-086','00000000-0000-4000-8000-000000000086','REAL','12345088','Broker-Live','CONNECTED')
on conflict (account_ref) do nothing;

do $$
declare
  v_row public.mt5_demo_scalping_settings;
begin
  perform set_config('request.jwt.claim.role','service_role',true);

  insert into public.mt5_demo_scalping_settings(
    account_ref,user_id,account_mode,symbol,lot_size
  ) values (
    'mt5-settings-demo-086','00000000-0000-4000-8000-000000000086','DEMO','XAUUSD',0.01
  ) returning * into v_row;
  if v_row.lot_size <> 0.01 or v_row.account_mode <> 'DEMO' or v_row.symbol <> 'XAUUSD' then
    raise exception 'Valid MT5 DEMO scalping preference was not stored';
  end if;

  update public.mt5_demo_scalping_settings
     set lot_size = 0.02, updated_at = now()
   where account_ref = 'mt5-settings-demo-086'
   returning * into v_row;
  if v_row.lot_size <> 0.02 then
    raise exception 'MT5 DEMO lot-size preference did not update';
  end if;

  begin
    insert into public.mt5_demo_scalping_settings(
      account_ref,user_id,account_mode,symbol,lot_size
    ) values (
      'mt5-settings-demo-086','00000000-0000-4000-8000-000000000087','DEMO','XAUUSD',0.01
    );
    raise exception 'Cross-owner MT5 settings unexpectedly accepted';
  exception when foreign_key_violation then
    null;
  end;

  begin
    insert into public.mt5_demo_scalping_settings(
      account_ref,user_id,account_mode,symbol,lot_size
    ) values (
      'mt5-settings-real-086','00000000-0000-4000-8000-000000000086','REAL','XAUUSD',0.01
    );
    raise exception 'REAL MT5 scalping settings unexpectedly accepted';
  exception when check_violation then
    null;
  end;

  begin
    update public.mt5_demo_scalping_settings set lot_size = 100.00000001
     where account_ref = 'mt5-settings-demo-086';
    raise exception 'Out-of-range lot size unexpectedly accepted';
  exception when check_violation or numeric_value_out_of_range then
    null;
  end;

  begin
    update public.mt5_demo_scalping_settings set symbol = 'XAUUSD.a'
     where account_ref = 'mt5-settings-demo-086';
    raise exception 'Unapproved symbol unexpectedly accepted';
  exception when check_violation then
    null;
  end;

  if not (select relrowsecurity from pg_class where oid='public.mt5_demo_scalping_settings'::regclass) then
    raise exception 'MT5 DEMO settings RLS must be enabled';
  end if;
  if has_table_privilege('anon','public.mt5_demo_scalping_settings','SELECT')
     or has_table_privilege('authenticated','public.mt5_demo_scalping_settings','SELECT')
     or has_table_privilege('anon','public.mt5_demo_scalping_settings','INSERT')
     or has_table_privilege('authenticated','public.mt5_demo_scalping_settings','UPDATE') then
    raise exception 'Browser roles must not access MT5 DEMO settings directly';
  end if;
  if not has_table_privilege('service_role','public.mt5_demo_scalping_settings','SELECT')
     or not has_table_privilege('service_role','public.mt5_demo_scalping_settings','INSERT')
     or not has_table_privilege('service_role','public.mt5_demo_scalping_settings','UPDATE') then
    raise exception 'Service role is missing MT5 settings privileges';
  end if;
end
$$;
