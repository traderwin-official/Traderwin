-- Disposable PostgreSQL integration test for the MT5 DEMO command outbox.
-- Run only after test/sql/demo_migration_bootstrap.sql and the queue migration.

insert into auth.users(id) values
  ('00000000-0000-4000-8000-000000000074')
on conflict (id) do nothing;

insert into public.mt5_terminal_bindings(
  account_ref, user_id, account_mode, broker_login, broker_server,
  connection_status, last_heartbeat_at
) values
  ('mt5-demo-account-074', '00000000-0000-4000-8000-000000000074',
   'DEMO', '12345678', 'Broker-Demo', 'CONNECTED', clock_timestamp()),
  ('mt5-demo-account-075', '00000000-0000-4000-8000-000000000074',
   'DEMO', '12345679', 'Broker-Demo', 'CONNECTED', clock_timestamp()),
  ('mt5-real-account-074', '00000000-0000-4000-8000-000000000074',
   'REAL', '87654321', 'Broker-Live', 'CONNECTED', clock_timestamp())
on conflict (account_ref) do update
  set connection_status = excluded.connection_status,
      last_heartbeat_at = excluded.last_heartbeat_at;

insert into public.mt5_execution_commands(
  account_ref, user_id, account_mode, command_type,
  idempotency_key, payload, expires_at
) values (
  'mt5-demo-account-074',
  '00000000-0000-4000-8000-000000000074',
  'DEMO', 'STOP_BOT', 'idem-stop-bot-account-074',
  '{"reason":"integration-test"}'::jsonb,
  clock_timestamp() + interval '2 minutes'
);

-- An order command may be stored for a later release, but the first bridge
-- transport release must not deliver it to the terminal.
insert into public.mt5_execution_commands(
  account_ref, user_id, account_mode, command_type,
  client_order_id, idempotency_key, payload, expires_at
) values (
  'mt5-demo-account-074',
  '00000000-0000-4000-8000-000000000074',
  'DEMO', 'PLACE_MARKET_ORDER',
  '33333333-3333-4333-8333-333333333333',
  'idem-order-account-074',
  '{"symbol":"XAUUSD","side":"BUY"}'::jsonb,
  clock_timestamp() + interval '2 minutes'
);

do $$
declare
  v_command public.mt5_execution_commands;
  v_again public.mt5_execution_commands;
  v_count integer;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);

  -- A future-dated heartbeat must not authorize delivery, even if it is
  -- within the five-second lower-bound window when interpreted incorrectly.
  update public.mt5_terminal_bindings
     set last_heartbeat_at = clock_timestamp() + interval '1 minute'
   where account_ref = 'mt5-demo-account-074';
  select count(*) into v_count
    from public.mt5_claim_execution_commands('mt5-demo-account-074', 5);
  if v_count <> 0 then
    raise exception 'future-dated heartbeat unexpectedly authorized MT5 command delivery';
  end if;
  update public.mt5_terminal_bindings
     set last_heartbeat_at = clock_timestamp()
   where account_ref = 'mt5-demo-account-074';

  select * into v_command
    from public.mt5_claim_execution_commands('mt5-demo-account-074', 5);
  if v_command.id is null or v_command.state <> 'DELIVERED'
     or v_command.delivery_attempts <> 1 then
    raise exception 'first MT5 command claim failed';
  end if;

  select count(*) into v_count
    from public.mt5_execution_commands
   where account_ref = 'mt5-demo-account-074'
     and command_type = 'PLACE_MARKET_ORDER'
     and state = 'QUEUED';
  if v_count <> 1 then
    raise exception 'order command was delivered before the broker execution release';
  end if;

  select count(*) into v_count
    from public.mt5_claim_execution_commands('mt5-demo-account-074', 5);
  if v_count <> 1 then
    raise exception 'unacknowledged MT5 command was not redelivered';
  end if;

  select * into v_again
    from public.mt5_execution_commands where id = v_command.id;
  if v_again.id <> v_command.id or v_again.delivery_attempts <> 1 then
    raise exception 'redelivery changed the stable command identity or incremented first-delivery attempts';
  end if;

  perform public.mt5_ack_execution_command(
    'mt5-demo-account-074', v_command.id,
    'event-received-account-074', 'RECEIVED', '{"terminal":"accepted"}'::jsonb
  );
  select * into v_again
    from public.mt5_execution_commands where id = v_command.id;
  if v_again.state <> 'ACKNOWLEDGED' then
    raise exception 'terminal acknowledgement did not advance command state';
  end if;

  -- Replaying the same event ID is harmless and must not change command state.
  perform public.mt5_ack_execution_command(
    'mt5-demo-account-074', v_command.id,
    'event-received-account-074', 'RECEIVED', '{"terminal":"accepted"}'::jsonb
  );
  select count(*) into v_count
    from public.mt5_execution_command_events
   where account_ref = 'mt5-demo-account-074'
     and event_id = 'event-received-account-074';
  if v_count <> 1 then
    raise exception 'duplicate terminal event was not deduplicated';
  end if;

  -- A future heartbeat must also suppress an already-delivered command in
  -- the return query; otherwise an old delivery could leak through the second
  -- half of the claim RPC even when no new command is eligible.
  insert into public.mt5_execution_commands(
    account_ref, user_id, account_mode, command_type,
    idempotency_key, payload, expires_at, state, delivered_at, delivery_attempts
  ) values (
    'mt5-demo-account-074',
    '00000000-0000-4000-8000-000000000074',
    'DEMO', 'STOP_BOT', 'idem-future-heartbeat-redelivery-074',
    '{"reason":"future-heartbeat-redelivery-test"}'::jsonb,
    clock_timestamp() + interval '2 minutes',
    'DELIVERED', clock_timestamp(), 1
  );
  update public.mt5_terminal_bindings
     set last_heartbeat_at = clock_timestamp() + interval '1 minute'
   where account_ref = 'mt5-demo-account-074';
  select count(*) into v_count
    from public.mt5_claim_execution_commands('mt5-demo-account-074', 5);
  if v_count <> 0 then
    raise exception 'future-dated heartbeat leaked an already-delivered MT5 command';
  end if;
  update public.mt5_terminal_bindings
     set last_heartbeat_at = clock_timestamp()
   where account_ref = 'mt5-demo-account-074';
  perform public.mt5_ack_execution_command(
    'mt5-demo-account-074',
    (select id from public.mt5_execution_commands
      where account_ref = 'mt5-demo-account-074'
        and idempotency_key = 'idem-future-heartbeat-redelivery-074'),
    'event-future-heartbeat-ack-074', 'RECEIVED',
    '{"terminal":"accepted-after-heartbeat-recovery"}'::jsonb
  );

  -- The same event ID cannot be reused for a different command or altered evidence.
  insert into public.mt5_execution_commands(
    account_ref, user_id, account_mode, command_type,
    idempotency_key, payload, expires_at
  ) values (
    'mt5-demo-account-074',
    '00000000-0000-4000-8000-000000000074',
    'DEMO', 'START_BOT', 'idem-start-bot-account-074',
    '{"reason":"second-command"}'::jsonb,
    clock_timestamp() + interval '2 minutes'
  ) returning * into v_again;

  -- APPLIED requires a terminal-confirmed state matching the requested control.
  select * into v_command
    from public.mt5_claim_execution_commands('mt5-demo-account-074', 5);
  if v_command.id <> v_again.id or v_command.state <> 'DELIVERED' then
    raise exception 'START_BOT command was not delivered for APPLIED evidence test';
  end if;

  begin
    perform public.mt5_ack_execution_command(
      'mt5-demo-account-074', v_command.id,
      'event-applied-invalid-0001', 'APPLIED', '{"botState":"RUNNING"}'::jsonb
    );
    raise exception 'APPLIED without terminal confirmation unexpectedly succeeded';
  exception when invalid_parameter_value then
    null;
  end;

  begin
    perform public.mt5_ack_execution_command(
      'mt5-demo-account-074', v_command.id,
      'event-applied-wrong-state-01', 'APPLIED',
      '{"terminalStatus":"CONFIRMED","botState":"STOPPED"}'::jsonb
    );
    raise exception 'START_BOT accepted a STOPPED state';
  exception when invalid_parameter_value then
    null;
  end;

  begin
    perform public.mt5_ack_execution_command(
      'mt5-demo-account-074', v_command.id,
      'event-applied-start-0001', 'APPLIED',
      '{"terminalStatus":"CONFIRMED","botState":"RUNNING"}'::jsonb
    );
    raise exception 'START_BOT was marked APPLIED without a strategy executor';
  exception when invalid_parameter_value then
    null;
  end;
  select * into v_again
    from public.mt5_execution_commands where id = v_command.id;
  if v_again.state <> 'DELIVERED' then
    raise exception 'blocked START_BOT acknowledgement changed durable command state';
  end if;
  -- Explicitly reject this unsupported START command so it is not redelivered
  -- during the following STOP_BOT fixture.
  perform public.mt5_ack_execution_command(
    'mt5-demo-account-074', v_command.id,
    'event-start-executor-disabled-01', 'REJECTED',
    '{"errorCode":"EXECUTOR_NOT_DEPLOYED"}'::jsonb
  );

  insert into public.mt5_execution_commands(
    account_ref, user_id, account_mode, command_type,
    idempotency_key, payload, expires_at
  ) values (
    'mt5-demo-account-074',
    '00000000-0000-4000-8000-000000000074',
    'DEMO', 'STOP_BOT', 'idem-stop-bot-second-074',
    '{"reason":"verify-stop-evidence"}'::jsonb,
    clock_timestamp() + interval '2 minutes'
  );

  select * into v_command
    from public.mt5_claim_execution_commands('mt5-demo-account-074', 5);
  if v_command.command_type <> 'STOP_BOT' or v_command.state <> 'DELIVERED' then
    raise exception 'STOP_BOT command was not delivered for APPLIED evidence test';
  end if;

  begin
    perform public.mt5_ack_execution_command(
      'mt5-demo-account-074', v_command.id,
      'event-applied-stop-wrong-01', 'APPLIED',
      '{"terminalStatus":"CONFIRMED","botState":"RUNNING"}'::jsonb
    );
    raise exception 'STOP_BOT accepted a RUNNING state';
  exception when invalid_parameter_value then
    null;
  end;
  begin
    perform public.mt5_ack_execution_command(
      'mt5-demo-account-074', v_command.id,
      'event-applied-stop-no-cancel-01', 'APPLIED',
      '{"terminalStatus":"CONFIRMED","botState":"STOPPED"}'::jsonb
    );
    raise exception 'STOP_BOT accepted missing pending-order cancellation evidence';
  exception when invalid_parameter_value then
    null;
  end;

  perform public.mt5_ack_execution_command(
    'mt5-demo-account-074', v_command.id,
    'event-applied-stop-0001', 'APPLIED',
    '{"terminalStatus":"CONFIRMED","botState":"STOPPED","pendingOrdersCancelled":true}'::jsonb
  );

  begin
    perform public.mt5_ack_execution_command(
      'mt5-demo-account-074', v_command.id,
      'event-received-account-074', 'RECEIVED', '{"terminal":"accepted"}'::jsonb
    );
    raise exception 'terminal event ID reuse across commands unexpectedly accepted';
  exception when unique_violation then
    null;
  end;

  -- Future order/position command types are not claimable by the current
  -- bridge release and cannot be marked APPLIED through this database RPC.
  -- A terminal's own JSON acknowledgement is not independent broker evidence.
  insert into public.mt5_execution_commands(
    account_ref, user_id, account_mode, command_type,
    idempotency_key, payload, expires_at, state
  ) values (
    'mt5-demo-account-074',
    '00000000-0000-4000-8000-000000000074',
    'DEMO', 'PLACE_MARKET_ORDER', 'idem-place-order-evidence-074',
    '{"symbol":"XAUUSD","side":"BUY"}'::jsonb,
    clock_timestamp() + interval '2 minutes', 'DELIVERED'
  ) returning * into v_command;

  begin
    perform public.mt5_ack_execution_command(
      'mt5-demo-account-074', v_command.id,
      'event-order-no-fill-0001', 'APPLIED',
      '{"terminalStatus":"CONFIRMED","brokerConfirmed":true,"brokerOrderId":"10001"}'::jsonb
    );
    raise exception 'PLACE_MARKET_ORDER accepted without fill evidence';
  exception when invalid_parameter_value then
    null;
  end;

  begin
    perform public.mt5_ack_execution_command(
      'mt5-demo-account-074', v_command.id,
      'event-order-fill-000001', 'APPLIED',
      '{"terminalStatus":"CONFIRMED","brokerConfirmed":true,"brokerOrderId":"10001","filledVolume":0.01,"averageFillPrice":2300.50}'::jsonb
    );
    raise exception 'PLACE_MARKET_ORDER accepted terminal-supplied evidence without server-side broker reconciliation';
  exception when invalid_parameter_value then
    null;
  end;
  select * into v_again from public.mt5_execution_commands where id = v_command.id;
  if v_again.state <> 'DELIVERED' then
    raise exception 'blocked market-order acknowledgement changed durable command state';
  end if;

  insert into public.mt5_execution_commands(
    account_ref, user_id, account_mode, command_type,
    idempotency_key, payload, expires_at, state
  ) values (
    'mt5-demo-account-074',
    '00000000-0000-4000-8000-000000000074',
    'DEMO', 'MODIFY_PROTECTION', 'idem-modify-protection-074',
    '{"positionTicket":"10001"}'::jsonb,
    clock_timestamp() + interval '2 minutes', 'DELIVERED'
  ) returning * into v_command;

  begin
    perform public.mt5_ack_execution_command(
      'mt5-demo-account-074', v_command.id,
      'event-protection-no-sl-0001', 'APPLIED',
      '{"terminalStatus":"CONFIRMED","brokerConfirmed":true,"positionTicket":"10001","confirmedTakeProfit":2400}'::jsonb
    );
    raise exception 'MODIFY_PROTECTION accepted without confirmed stop loss';
  exception when invalid_parameter_value then
    null;
  end;

  begin
    perform public.mt5_ack_execution_command(
      'mt5-demo-account-074', v_command.id,
      'event-protection-confirm-01', 'APPLIED',
      '{"terminalStatus":"CONFIRMED","brokerConfirmed":true,"positionTicket":"10001","confirmedStopLoss":2290.25,"confirmedTakeProfit":2400}'::jsonb
    );
    raise exception 'MODIFY_PROTECTION accepted terminal-supplied evidence without server-side broker reconciliation';
  exception when invalid_parameter_value then
    null;
  end;
  select * into v_again from public.mt5_execution_commands where id = v_command.id;
  if v_again.state <> 'DELIVERED' then
    raise exception 'blocked protection acknowledgement changed durable command state';
  end if;

  insert into public.mt5_execution_commands(
    account_ref, user_id, account_mode, command_type,
    idempotency_key, payload, expires_at, state
  ) values (
    'mt5-demo-account-074',
    '00000000-0000-4000-8000-000000000074',
    'DEMO', 'CLOSE_POSITION', 'idem-close-position-074',
    '{"positionTicket":"10001"}'::jsonb,
    clock_timestamp() + interval '2 minutes', 'DELIVERED'
  ) returning * into v_command;

  begin
    perform public.mt5_ack_execution_command(
      'mt5-demo-account-074', v_command.id,
      'event-close-no-volume-0001', 'APPLIED',
      '{"terminalStatus":"CONFIRMED","brokerConfirmed":true,"positionTicket":"10001","remainingVolume":0}'::jsonb
    );
    raise exception 'CLOSE_POSITION accepted without closed volume evidence';
  exception when invalid_parameter_value then
    null;
  end;

  begin
    perform public.mt5_ack_execution_command(
      'mt5-demo-account-074', v_command.id,
      'event-close-confirm-0001', 'APPLIED',
      '{"terminalStatus":"CONFIRMED","brokerConfirmed":true,"positionTicket":"10001","closedVolume":0.01,"remainingVolume":0}'::jsonb
    );
    raise exception 'CLOSE_POSITION accepted terminal-supplied evidence without server-side broker reconciliation';
  exception when invalid_parameter_value then
    null;
  end;
  select * into v_again from public.mt5_execution_commands where id = v_command.id;
  if v_again.state <> 'DELIVERED' then
    raise exception 'blocked close acknowledgement changed durable command state';
  end if;

  -- Expired commands cannot be acknowledged even if they were delivered earlier.
  insert into public.mt5_execution_commands(
    account_ref, user_id, account_mode, command_type,
    idempotency_key, payload, created_at, expires_at, state, delivered_at
  ) values (
    'mt5-demo-account-074',
    '00000000-0000-4000-8000-000000000074',
    'DEMO', 'STOP_BOT', 'idem-expired-stop-account-074',
    '{}'::jsonb,
    clock_timestamp() - interval '2 minutes',
    clock_timestamp() - interval '1 minute',
    'DELIVERED',
    clock_timestamp() - interval '90 seconds'
  ) returning * into v_again;

  begin
    perform public.mt5_ack_execution_command(
      'mt5-demo-account-074', v_again.id,
      'event-expired-command-0001', 'RECEIVED', '{"terminal":"late"}'::jsonb
    );
    raise exception 'expired command acknowledgement unexpectedly accepted';
  exception when object_not_in_prerequisite_state then
    null;
  end;

  -- An event cannot be attached to a different terminal account.
  begin
    insert into public.mt5_execution_command_events(
      command_id, account_ref, event_id, event_type
    ) values (
      v_command.id, 'mt5-demo-account-075',
      'event-cross-account-0001', 'RECEIVED'
    );
    raise exception 'cross-account terminal event unexpectedly inserted';
  exception when foreign_key_violation then
    null;
  end;

  -- REAL terminal bindings can exist for telemetry, but REAL execution commands cannot.
  begin
    insert into public.mt5_execution_commands(
      account_ref, user_id, account_mode, command_type,
      idempotency_key, payload, expires_at
    ) values (
      'mt5-real-account-074',
      '00000000-0000-4000-8000-000000000074',
      'REAL', 'STOP_BOT', 'idem-real-command-account-074',
      '{}'::jsonb, clock_timestamp() + interval '1 minute'
    );
    raise exception 'REAL MT5 command unexpectedly inserted';
  exception when check_violation then
    null;
  end;

  -- A stale terminal heartbeat must block command delivery.
  update public.mt5_terminal_bindings
     set last_heartbeat_at = clock_timestamp() - interval '6 seconds'
   where account_ref = 'mt5-demo-account-075';
  insert into public.mt5_execution_commands(
    account_ref, user_id, account_mode, command_type,
    idempotency_key, payload, expires_at
  ) values (
    'mt5-demo-account-075',
    '00000000-0000-4000-8000-000000000074',
    'DEMO', 'STOP_BOT', 'idem-stale-stop-account-075',
    '{}'::jsonb, clock_timestamp() + interval '1 minute'
  );
  select count(*) into v_count
    from public.mt5_claim_execution_commands('mt5-demo-account-075', 5);
  if v_count <> 0 then
    raise exception 'stale MT5 terminal received an executable command';
  end if;

  -- Browser roles cannot call the command claim RPC or read the outbox.
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  if has_table_privilege('authenticated', 'public.mt5_execution_commands', 'SELECT') then
    raise exception 'authenticated role can read the MT5 command outbox';
  end if;
  begin
    perform * from public.mt5_claim_execution_commands('mt5-demo-account-074', 5);
    raise exception 'authenticated role unexpectedly claimed MT5 commands';
  exception when insufficient_privilege then
    null;
  end;
end;
$$;


-- Pairing stores only unique SHA-256 hashes; the raw terminal token is never
-- persisted and revoked credentials can be cleared without deleting history.
update public.mt5_terminal_bindings
   set terminal_token_hash = repeat('a', 64),
       terminal_token_created_at = clock_timestamp()
 where account_ref = 'mt5-demo-account-074';
update public.mt5_terminal_bindings
   set terminal_token_hash = repeat('b', 64),
       terminal_token_created_at = clock_timestamp()
 where account_ref = 'mt5-demo-account-075';

do $$
declare
  v_count integer;
begin
  begin
    update public.mt5_terminal_bindings
       set terminal_token_hash = repeat('a', 64)
     where account_ref = 'mt5-demo-account-075';
    raise exception 'duplicate terminal token hash unexpectedly accepted';
  exception when unique_violation then
    null;
  end;

  begin
    update public.mt5_terminal_bindings
       set terminal_token_hash = 'not-a-sha256-hash'
     where account_ref = 'mt5-demo-account-075';
    raise exception 'malformed terminal token hash unexpectedly accepted';
  exception when check_violation then
    null;
  end;

  update public.mt5_terminal_bindings
     set connection_status = 'REVOKED',
         terminal_token_hash = null,
         terminal_token_created_at = null,
         terminal_token_last_used_at = null
   where account_ref = 'mt5-demo-account-075';

  select count(*) into v_count
    from public.mt5_terminal_bindings
   where account_ref = 'mt5-demo-account-075'
     and connection_status = 'REVOKED'
     and terminal_token_hash is null;
  if v_count <> 1 then
    raise exception 'terminal token revocation did not clear its stored hash';
  end if;

  select count(*) into v_count
    from public.mt5_execution_commands
   where account_ref = 'mt5-demo-account-075'
     and state = 'CANCELLED';
  if v_count <> 1 then
    raise exception 'terminal revocation did not cancel its queued command';
  end if;

  -- Re-pairing a revoked account must not revive a stale command.
  update public.mt5_terminal_bindings
     set connection_status = 'PENDING'
   where account_ref = 'mt5-demo-account-075';
  select count(*) into v_count
    from public.mt5_execution_commands
   where account_ref = 'mt5-demo-account-075'
     and state = 'CANCELLED';
  if v_count <> 1 then
    raise exception 'terminal re-pair unexpectedly revived a cancelled command';
  end if;
end;$$;
