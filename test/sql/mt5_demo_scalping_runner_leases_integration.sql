do $$
declare
  v_user uuid;
  v_account text := gen_random_uuid()::text;
  v_token_a uuid := gen_random_uuid();
  v_token_b uuid := gen_random_uuid();
  v_result record;
  v_released boolean;
begin
  perform set_config('request.jwt.claim.role','service_role',true);
  insert into auth.users default values returning id into v_user;
  insert into public.mt5_terminal_bindings(
    account_ref,user_id,account_mode,broker_login,broker_server,connection_status,last_heartbeat_at
  ) values (
    v_account,v_user,'DEMO','123456','Broker-Demo','CONNECTED',now()
  );

  select * into v_result from public.mt5_acquire_demo_scalping_runner_lease(
    v_user,v_account,v_token_a,15
  );
  if v_result.acquired is not true or v_result.lease_token <> v_token_a then
    raise exception 'First owner-bound runner lease was not acquired';
  end if;

  select * into v_result from public.mt5_acquire_demo_scalping_runner_lease(
    v_user,v_account,v_token_b,15
  );
  if v_result.acquired is not false or v_result.lease_token is not null then
    raise exception 'Concurrent runner unexpectedly acquired the same account lease';
  end if;

  -- Simulate worker death: expiry allows a new fencing token to take over.
  update public.mt5_demo_scalping_runner_leases
     set acquired_at=now()-interval '2 seconds',
         expires_at=now()-interval '1 second'
   where account_ref=v_account and lease_token=v_token_a;
  select * into v_result from public.mt5_acquire_demo_scalping_runner_lease(
    v_user,v_account,v_token_b,15
  );
  if v_result.acquired is not true or v_result.lease_token <> v_token_b then
    raise exception 'Expired runner lease was not safely reclaimed';
  end if;

  select * into v_result from public.mt5_renew_demo_scalping_runner_lease(
    v_user,v_account,v_token_a,15
  );
  if v_result.renewed is not false then
    raise exception 'Stale fencing token renewed a replacement lease';
  end if;

  select public.mt5_release_demo_scalping_runner_lease(v_user,v_account,v_token_a)
    into v_released;
  if v_released is not false then
    raise exception 'Stale fencing token released a replacement lease';
  end if;

  select public.mt5_release_demo_scalping_runner_lease(v_user,v_account,v_token_b)
    into v_released;
  if v_released is not true then
    raise exception 'Current fencing token could not release its lease';
  end if;

  update public.mt5_terminal_bindings
     set last_heartbeat_at=now()-interval '10 seconds'
   where account_ref=v_account;
  begin
    perform * from public.mt5_acquire_demo_scalping_runner_lease(
      v_user,v_account,gen_random_uuid(),15
    );
    raise exception 'Stale terminal heartbeat unexpectedly acquired runner lease';
  exception when raise_exception then
    if sqlerrm='Stale terminal heartbeat unexpectedly acquired runner lease' then raise; end if;
  end;

  if not (select relrowsecurity from pg_class
           where oid='public.mt5_demo_scalping_runner_leases'::regclass) then
    raise exception 'Runner lease table must have RLS enabled';
  end if;
  if has_table_privilege('anon','public.mt5_demo_scalping_runner_leases','SELECT')
     or has_table_privilege('authenticated','public.mt5_demo_scalping_runner_leases','SELECT')
     or has_table_privilege('service_role','public.mt5_demo_scalping_runner_leases','SELECT') then
    raise exception 'Runner lease table must not be directly readable';
  end if;
  if has_function_privilege('anon',
    'public.mt5_acquire_demo_scalping_runner_lease(uuid,text,uuid,integer)','EXECUTE')
    or has_function_privilege('authenticated',
    'public.mt5_acquire_demo_scalping_runner_lease(uuid,text,uuid,integer)','EXECUTE') then
    raise exception 'Browser roles must not acquire runner leases';
  end if;
  if not has_function_privilege('service_role',
    'public.mt5_acquire_demo_scalping_runner_lease(uuid,text,uuid,integer)','EXECUTE') then
    raise exception 'Service role must execute runner lease RPC';
  end if;
end
$$;
