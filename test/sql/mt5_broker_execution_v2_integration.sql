-- Integration contract for the separate v2 MT5 DEMO broker command lane.
-- Run after the queue, token-binding, STOP-only and server-verified-ack migrations.

insert into auth.users(id) values ('00000000-0000-4000-8000-000000000094')
on conflict (id) do nothing;

insert into public.mt5_terminal_bindings(
  account_ref,user_id,account_mode,broker_login,broker_server,
  connection_status,last_heartbeat_at
) values (
  '00000000-0000-4000-8000-000000000094','00000000-0000-4000-8000-000000000094',
  'DEMO','12340994','Broker-Demo','CONNECTED',clock_timestamp()
) on conflict (account_ref) do update
set connection_status='CONNECTED',last_heartbeat_at=clock_timestamp();

insert into public.mt5_execution_commands(
  account_ref,user_id,account_mode,command_type,idempotency_key,payload,expires_at
) values (
  '00000000-0000-4000-8000-000000000094','00000000-0000-4000-8000-000000000094',
  'DEMO','PLACE_MARKET_ORDER','idem-v2-order-account-094',
  '{"symbol":"XAUUSD","side":"BUY","volume":0.01,"expectedPrice":2650.12,"stopLoss":2648.12,"takeProfit":2654.12,"magicNumber":62026001}'::jsonb,
  clock_timestamp()+interval '2 minutes'
);

do $$
declare
  v_command public.mt5_execution_commands;
  v_again public.mt5_execution_commands;
  v_count integer;
  i integer;
begin
  perform set_config('request.jwt.claim.role','service_role',true);

  -- The old v1 RPC must never claim broker mutations.
  select count(*) into v_count
    from public.mt5_claim_execution_commands('00000000-0000-4000-8000-000000000094',5);
  if v_count<>0 then
    raise exception 'v1 STOP-only claim RPC returned a broker order';
  end if;

  -- V2 claim requires the same fresh, past-dated heartbeat fence.
  update public.mt5_terminal_bindings
     set last_heartbeat_at=clock_timestamp()+interval '1 minute'
   where account_ref='00000000-0000-4000-8000-000000000094';
  select count(*) into v_count
    from public.mt5_claim_broker_execution_commands('00000000-0000-4000-8000-000000000094',5);
  if v_count<>0 then
    raise exception 'v2 claim accepted a future heartbeat';
  end if;
  update public.mt5_terminal_bindings
     set last_heartbeat_at=clock_timestamp()
   where account_ref='00000000-0000-4000-8000-000000000094';

  select * into v_command
    from public.mt5_claim_broker_execution_commands('00000000-0000-4000-8000-000000000094',5);
  if v_command.id is null or v_command.state<>'DELIVERED' or v_command.delivery_attempts<>1 then
    raise exception 'v2 first delivery did not atomically claim and increment attempt count';
  end if;

  select * into v_again
    from public.mt5_claim_broker_execution_commands('00000000-0000-4000-8000-000000000094',5);
  if v_again.id<>v_command.id or v_again.delivery_attempts<>2 then
    raise exception 'v2 redelivery did not preserve identity and increment exactly once';
  end if;

  -- A heartbeat from the future suppresses even an already delivered command.
  update public.mt5_terminal_bindings
     set last_heartbeat_at=clock_timestamp()+interval '1 minute'
   where account_ref='00000000-0000-4000-8000-000000000094';
  select count(*) into v_count
    from public.mt5_claim_broker_execution_commands('00000000-0000-4000-8000-000000000094',5);
  if v_count<>0 then
    raise exception 'future heartbeat leaked an already-delivered v2 command';
  end if;
  update public.mt5_terminal_bindings
     set last_heartbeat_at=clock_timestamp()
   where account_ref='00000000-0000-4000-8000-000000000094';

  -- Repeated polls have a strict upper bound; after 20 deliveries no further
  -- response can cause the terminal to receive the same command indefinitely.
  for i in 3..20 loop
    select * into v_again
      from public.mt5_claim_broker_execution_commands('00000000-0000-4000-8000-000000000094',5);
    if v_again.id<>v_command.id or v_again.delivery_attempts<>i then
      raise exception 'v2 bounded redelivery counter mismatch at attempt %',i;
    end if;
  end loop;
  select count(*) into v_count
    from public.mt5_claim_broker_execution_commands('00000000-0000-4000-8000-000000000094',5);
  if v_count<>0 then
    raise exception 'v2 command exceeded its 20-delivery cap';
  end if;

  -- Terminal-supplied confirmation alone cannot mark the order APPLIED.
  begin
    perform public.mt5_ack_execution_command(
      '00000000-0000-4000-8000-000000000094',v_command.id,'event-v2-no-server-proof-0001','APPLIED',
      '{"terminalStatus":"CONFIRMED","brokerConfirmed":true}'::jsonb
    );
    raise exception 'v2 order was marked APPLIED without server broker-evidence verification';
  exception when invalid_parameter_value then
    null;
  end;

  -- This marker is injected only by the bridge after matching the immutable
  -- queued payload to the latest authenticated broker snapshot.
  perform public.mt5_ack_execution_command(
    '00000000-0000-4000-8000-000000000094',v_command.id,'event-v2-server-proof-0001','APPLIED',
    '{"terminalStatus":"CONFIRMED","brokerConfirmed":true,"brokerEvidenceVerified":true,"brokerOrderId":"9001"}'::jsonb
  );
  select * into v_again from public.mt5_execution_commands where id=v_command.id;
  if v_again.state<>'APPLIED' or v_again.terminal_event_id<>'event-v2-server-proof-0001' then
    raise exception 'server-verified v2 APPLIED acknowledgement was not persisted';
  end if;

  select count(*) into v_count
    from public.mt5_execution_command_events
   where account_ref='00000000-0000-4000-8000-000000000094'
     and command_id=v_command.id
     and event_id='event-v2-server-proof-0001'
     and event_type='APPLIED';
  if v_count<>1 then
    raise exception 'APPLIED was not persisted as a unique immutable event';
  end if;
end;
$$;
