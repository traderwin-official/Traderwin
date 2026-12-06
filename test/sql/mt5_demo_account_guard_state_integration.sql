do $$
declare
  v_user uuid;
  v_account text := gen_random_uuid()::text;
  v_row public.mt5_demo_account_guard_state;
  v_day date := current_date;
  v_day_start timestamptz := date_trunc('day', now());
  v_snapshot timestamptz := now() - interval '1 second';
begin
  perform set_config('request.jwt.claim.role','service_role',true);
  insert into auth.users default values returning id into v_user;
  insert into public.mt5_terminal_bindings(
    account_ref,user_id,account_mode,broker_login,broker_server,connection_status
  ) values (v_account,v_user,'DEMO','123456','Broker-Demo','CONNECTED');

  select * into v_row from public.mt5_update_demo_account_guard_state(
    v_user,v_account,v_day,'123456','Broker-Demo',
    v_day_start,10000,'MT5_ACCOUNT_HISTORY',true,
    v_day_start - interval '5 minutes',now(),
    repeat('a',64),18,v_snapshot,repeat('b',64)
  );
  if v_row.day_start_balance <> 10000 or v_row.peak_bot_floating_profit_usd <> 18 then
    raise exception 'Verified MT5 DEMO guard state was not initialized';
  end if;

  v_snapshot := now();
  select * into v_row from public.mt5_update_demo_account_guard_state(
    v_user,v_account,v_day,'123456','Broker-Demo',
    v_day_start,10000,'MT5_ACCOUNT_HISTORY',true,
    v_day_start - interval '5 minutes',now(),
    repeat('a',64),11,v_snapshot,repeat('c',64)
  );
  if v_row.peak_bot_floating_profit_usd <> 18 or v_row.last_bot_floating_profit_usd <> 11 then
    raise exception 'Guard peak must remain monotonic across a retracement';
  end if;

  begin
    perform * from public.mt5_update_demo_account_guard_state(
      v_user,v_account,v_day,'123456','Broker-Demo',
      v_day_start,9000,'MT5_ACCOUNT_HISTORY',true,
      v_day_start - interval '5 minutes',now(),
      repeat('d',64),12,now(),repeat('e',64)
    );
    raise exception 'Changed day-start baseline unexpectedly accepted';
  exception when raise_exception then
    if sqlerrm='Changed day-start baseline unexpectedly accepted' then raise; end if;
  end;

  begin
    perform * from public.mt5_update_demo_account_guard_state(
      v_user,gen_random_uuid()::text,v_day,'123456','Broker-Demo',
      v_day_start,10000,'CURRENT_BALANCE',true,
      v_day_start - interval '5 minutes',now(),
      repeat('f',64),12,now(),repeat('1',64)
    );
    raise exception 'Unverified current balance unexpectedly accepted';
  exception when raise_exception then
    if sqlerrm='Unverified current balance unexpectedly accepted' then raise; end if;
  end;

  if not (select relrowsecurity from pg_class where oid='public.mt5_demo_account_guard_state'::regclass) then
    raise exception 'Guard state RLS must be enabled';
  end if;
  if has_table_privilege('anon','public.mt5_demo_account_guard_state','SELECT')
     or has_table_privilege('authenticated','public.mt5_demo_account_guard_state','SELECT') then
    raise exception 'Browser roles must not access guard state';
  end if;
  if has_table_privilege('service_role','public.mt5_demo_account_guard_state','SELECT')
     or has_table_privilege('service_role','public.mt5_demo_account_guard_state','INSERT')
     or has_table_privilege('service_role','public.mt5_demo_account_guard_state','UPDATE') then
    raise exception 'Guard state must only be accessed through the audited RPC';
  end if;
  if has_function_privilege('anon',
    'public.mt5_update_demo_account_guard_state(uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,timestamptz,text,numeric,timestamptz,text)',
    'EXECUTE')
    or has_function_privilege('authenticated',
    'public.mt5_update_demo_account_guard_state(uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,timestamptz,text,numeric,timestamptz,text)',
    'EXECUTE') then
    raise exception 'Browser roles must not execute guard state RPC';
  end if;
  if not has_function_privilege('service_role',
    'public.mt5_update_demo_account_guard_state(uuid,text,date,text,text,timestamptz,numeric,text,boolean,timestamptz,timestamptz,text,numeric,timestamptz,text)',
    'EXECUTE') then
    raise exception 'Service role must execute guard state RPC';
  end if;
end
$$;
