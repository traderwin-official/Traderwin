-- Enqueue RPC admission, ownership, heartbeat, payload and idempotency integration.
insert into auth.users(id) values ('00000000-0000-4000-8000-000000000095')
on conflict (id) do nothing;

insert into public.mt5_terminal_bindings(
  account_ref,user_id,account_mode,broker_login,broker_server,connection_status,last_heartbeat_at
) values
  ('00000000-0000-4000-8000-000000000095','00000000-0000-4000-8000-000000000095','DEMO','12340995','Broker-Demo','CONNECTED',clock_timestamp()),
  ('00000000-0000-4000-8000-000000000096','00000000-0000-4000-8000-000000000095','REAL','12340996','Broker-Live','CONNECTED',clock_timestamp())
on conflict (account_ref) do update
set connection_status='CONNECTED',last_heartbeat_at=clock_timestamp();

do $$
declare
  v_payload jsonb := '{"symbol":"XAUUSD","side":"BUY","volume":0.01,"expectedPrice":2650.12,"stopLoss":2648.12,"takeProfit":2654.12,"magicNumber":62026001}'::jsonb;
  v_command public.mt5_execution_commands;
  v_again public.mt5_execution_commands;
  v_failed boolean := false;
begin
  perform set_config('request.jwt.claim.role','service_role',true);

  select * into v_command
    from public.mt5_enqueue_broker_market_order(
      '00000000-0000-4000-8000-000000000095',
      '00000000-0000-4000-8000-000000000095',
      'enqueue-idempotency-key-095',v_payload,clock_timestamp()+interval '30 seconds'
    );
  if v_command.id is null or v_command.state<>'QUEUED'
     or v_command.command_type<>'PLACE_MARKET_ORDER' or v_command.account_mode<>'DEMO' then
    raise exception 'valid admitted DEMO order was not enqueued';
  end if;

  select * into v_again
    from public.mt5_enqueue_broker_market_order(
      '00000000-0000-4000-8000-000000000095',
      '00000000-0000-4000-8000-000000000095',
      'enqueue-idempotency-key-095',v_payload,clock_timestamp()+interval '30 seconds'
    );
  if v_again.id<>v_command.id then
    raise exception 'same idempotency key created a duplicate market command';
  end if;

  begin
    perform public.mt5_enqueue_broker_market_order(
      '00000000-0000-4000-8000-000000000095',
      '00000000-0000-4000-8000-000000000095',
      'enqueue-idempotency-key-095',
      jsonb_set(v_payload,'{takeProfit}','2655.12'::jsonb),
      clock_timestamp()+interval '30 seconds'
    );
    raise exception 'idempotency key reuse with changed payload was accepted';
  exception when unique_violation then
    null;
  end;

  begin
    perform public.mt5_enqueue_broker_market_order(
      '00000000-0000-4000-8000-000000000096',
      '00000000-0000-4000-8000-000000000095',
      'enqueue-real-account-key-0001',v_payload,clock_timestamp()+interval '30 seconds'
    );
    raise exception 'REAL account was accepted by DEMO enqueue';
  exception when insufficient_privilege then
    null;
  end;

  update public.mt5_terminal_bindings
     set last_heartbeat_at=clock_timestamp()-interval '10 seconds'
   where account_ref='00000000-0000-4000-8000-000000000095';
  begin
    perform public.mt5_enqueue_broker_market_order(
      '00000000-0000-4000-8000-000000000095',
      '00000000-0000-4000-8000-000000000095',
      'enqueue-stale-heartbeat-0001',v_payload,clock_timestamp()+interval '30 seconds'
    );
    raise exception 'stale terminal heartbeat was accepted';
  exception when insufficient_privilege then
    null;
  end;
  update public.mt5_terminal_bindings
     set last_heartbeat_at=clock_timestamp()
   where account_ref='00000000-0000-4000-8000-000000000095';

  perform set_config('request.jwt.claim.role','anon',true);
  begin
    perform public.mt5_enqueue_broker_market_order(
      '00000000-0000-4000-8000-000000000095',
      '00000000-0000-4000-8000-000000000095',
      'enqueue-anon-role-key-0001',v_payload,clock_timestamp()+interval '30 seconds'
    );
    raise exception 'anon role was allowed to enqueue a market order';
  exception when insufficient_privilege then
    null;
  end;
end;
$$;
