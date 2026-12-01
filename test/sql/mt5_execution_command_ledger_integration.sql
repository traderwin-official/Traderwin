\set ON_ERROR_STOP on
set role service_role;
do $$
declare
  v_demo_sequence bigint;
  v_demo_sequence_2 bigint;
  v_demo_sequence_3 bigint;
  v_rebind_sequence bigint;
  v_rebind_id uuid := gen_random_uuid();
  v_real_sequence bigint;
  v_demo_id uuid := gen_random_uuid();
  v_real_id uuid := gen_random_uuid();
  v_payload jsonb;
  v_row public.mt5_execution_commands%rowtype;
  v_duplicate public.mt5_execution_commands%rowtype;
  v_conflict_payload jsonb;
  v_conflict_id uuid := gen_random_uuid();
  v_ordered_id uuid := gen_random_uuid();
  v_late_id uuid := gen_random_uuid();
  v_digest text;
begin
  v_demo_sequence := public.traderwin_reserve_mt5_command_sequence('DEMO','mt5-demo-account-1');
  v_digest := repeat('a',64);
  v_payload := jsonb_build_object(
    'protocolVersion', 'SHARED_MT5_V1', 'action', 'PREPARE',
    'commandId', v_demo_id::text, 'accountMode', 'DEMO',
    'accountRef', 'mt5-demo-account-1', 'login', '123456',
    'server', 'Broker-Demo', 'sequence', v_demo_sequence::text,
    'idempotencyKey', 'demo-idempotency-1', 'payloadDigest', v_digest, 'signature', repeat('b',64),
    'payload', jsonb_build_object('broker','MT5','accountMode','DEMO',
      'accountRef','mt5-demo-account-1','executionAuthorized',false)
  );
  v_row := public.traderwin_prepare_mt5_command(
    v_demo_id, 'DEMO', 'mt5-demo-account-1', 123456, 'Broker-Demo',
    v_demo_sequence, 'demo-idempotency-1', v_digest,
    repeat('b',64), v_payload, now() + interval '2 minutes'
  );
  if v_row.status <> 'PREPARED' or v_row.execution_authorized is not false then
    raise exception 'DEMO command was not persisted as non-executable PREPARED';
  end if;
  if not exists (
    select 1 from public.mt5_execution_command_events
    where command_id = v_demo_id and event_type = 'PREPARED'
      and payload_digest = v_row.payload_digest
  ) then
    raise exception 'MT5 preparation did not append its audit event';
  end if;
  begin
    update public.mt5_execution_commands set status = 'QUEUED' where command_id = v_demo_id;
    raise exception 'Immutable MT5 command update unexpectedly succeeded';
  exception when others then
    if sqlerrm not like '%immutable%' and sqlerrm not like '%permission denied%' then raise; end if;
  end;
  begin
    update public.mt5_execution_command_events set event_data = '{}'::jsonb where command_id = v_demo_id;
    raise exception 'Immutable MT5 audit event update unexpectedly succeeded';
  exception when others then
    if sqlerrm not like '%immutable%' and sqlerrm not like '%permission denied%' then raise; end if;
  end;
  if not exists (select 1 from public.mt5_execution_command_events
      where command_id = v_demo_id and event_type = 'PREPARED'
        and account_mode = 'DEMO' and payload_digest = v_digest) then
    raise exception 'DEMO PREPARED audit event was not written atomically';
  end if;
  begin
    update public.mt5_execution_commands set payload = payload || '{"tampered":true}'::jsonb
     where command_id = v_demo_id;
    raise exception 'Immutable MT5 command envelope was updated';
  exception when others then
    if sqlerrm not like '%immutable%' and sqlerrm not like '%permission denied%' then raise; end if;
  end;
  begin
    update public.mt5_execution_command_events set event_data = '{"tampered":true}'::jsonb
     where command_id = v_demo_id;
    raise exception 'Append-only MT5 audit event was updated';
  exception when others then
    if sqlerrm not like '%immutable%' and sqlerrm not like '%permission denied%' then raise; end if;
  end;

  -- The JSON envelope signature must match the separately stored signature.
  v_conflict_payload := jsonb_set(v_payload, '{signature}', to_jsonb(repeat('c',64)), true);
  begin
    perform public.traderwin_prepare_mt5_command(
      v_demo_id, 'DEMO', 'mt5-demo-account-1', 123456, 'Broker-Demo',
      v_demo_sequence, 'demo-idempotency-1', v_digest,
      repeat('b',64), v_conflict_payload, now() + interval '2 minutes'
    );
    raise exception 'MT5 payload accepted a mismatched signature';
  exception when others then
    if sqlerrm not like '%signed, non-executable PREPARE envelope%' then raise; end if;
  end;

  v_duplicate := public.traderwin_prepare_mt5_command(
    v_demo_id, 'DEMO', 'mt5-demo-account-1', 123456, 'Broker-Demo',
    v_demo_sequence, 'demo-idempotency-1', v_digest,
    repeat('b',64), v_payload, now() + interval '2 minutes'
  );
  if v_duplicate.command_id <> v_demo_id then
    raise exception 'Duplicate idempotency request did not return the original command';
  end if;

  v_digest := repeat('b',64);
  v_conflict_payload := jsonb_set(v_payload, '{commandId}', to_jsonb(v_conflict_id::text), true);
  v_conflict_payload := jsonb_set(v_conflict_payload, '{payloadDigest}', to_jsonb(v_digest), true);
  begin
    perform public.traderwin_prepare_mt5_command(
      v_conflict_id, 'DEMO', 'mt5-demo-account-1', 123456, 'Broker-Demo',
      v_demo_sequence, 'demo-idempotency-1', v_digest,
      repeat('b',64), v_conflict_payload, now() + interval '2 minutes'
    );
    raise exception 'Conflicting idempotency payload was accepted';
  exception when others then
    if sqlerrm not like '%different payload digest%' then raise; end if;
  end;

  -- A known account reference cannot be rebound to a different terminal login.
  v_rebind_sequence := public.traderwin_reserve_mt5_command_sequence('DEMO','mt5-demo-account-1');
  v_digest := repeat('f',64);
  v_conflict_payload := jsonb_build_object(
    'protocolVersion','SHARED_MT5_V1','action','PREPARE',
    'commandId',v_rebind_id::text,'accountMode','DEMO',
    'accountRef','mt5-demo-account-1','login','999999',
    'server','Broker-Demo','sequence',v_rebind_sequence::text,
    'idempotencyKey','demo-account-rebind','payloadDigest',v_digest,'signature',repeat('f',64),
    'payload',jsonb_build_object('broker','MT5','accountMode','DEMO',
      'accountRef','mt5-demo-account-1','executionAuthorized',false)
  );
  begin
    perform public.traderwin_prepare_mt5_command(
      v_rebind_id,'DEMO','mt5-demo-account-1',999999,'Broker-Demo',
      v_rebind_sequence,'demo-account-rebind',v_digest,repeat('f',64),
      v_conflict_payload,now() + interval '2 minutes'
    );
    raise exception 'MT5 account reference was rebound to a different login';
  exception when others then
    if sqlerrm not like '%already bound to a different login%' then raise; end if;
  end;

  v_demo_sequence_2 := public.traderwin_reserve_mt5_command_sequence('DEMO','mt5-demo-account-1');
  v_demo_sequence_3 := public.traderwin_reserve_mt5_command_sequence('DEMO','mt5-demo-account-1');
  v_digest := repeat('c',64);
  v_payload := jsonb_build_object(
    'protocolVersion','SHARED_MT5_V1','action','PREPARE',
    'commandId', v_ordered_id::text, 'accountMode', 'DEMO',
    'accountRef', 'mt5-demo-account-1', 'login', '123456',
    'server', 'Broker-Demo', 'sequence', v_demo_sequence_3::text,
    'idempotencyKey', 'demo-sequence-3','payloadDigest',v_digest,'signature',repeat('b',64),
    'payload',jsonb_build_object('broker','MT5','accountMode','DEMO',
      'accountRef','mt5-demo-account-1','executionAuthorized',false)
  );
  perform public.traderwin_prepare_mt5_command(
    v_ordered_id, 'DEMO', 'mt5-demo-account-1', 123456, 'Broker-Demo',
    v_demo_sequence_3, 'demo-sequence-3', v_digest,
    repeat('b',64), v_payload, now() + interval '2 minutes'
  );

  v_digest := repeat('d',64);
  v_payload := jsonb_build_object(
    'protocolVersion','SHARED_MT5_V1','action','PREPARE',
    'commandId', v_late_id::text, 'accountMode', 'DEMO',
    'accountRef', 'mt5-demo-account-1', 'login', '123456',
    'server', 'Broker-Demo', 'sequence', v_demo_sequence_2::text,
    'idempotencyKey', 'demo-sequence-2-late','payloadDigest',v_digest,'signature',repeat('b',64),
    'payload',jsonb_build_object('broker','MT5','accountMode','DEMO',
      'accountRef','mt5-demo-account-1','executionAuthorized',false)
  );
  begin
    perform public.traderwin_prepare_mt5_command(
      v_late_id, 'DEMO', 'mt5-demo-account-1', 123456, 'Broker-Demo',
      v_demo_sequence_2, 'demo-sequence-2-late', v_digest,
      repeat('b',64), v_payload, now() + interval '2 minutes'
    );
    raise exception 'Out-of-order MT5 sequence was accepted';
  exception when others then
    if sqlerrm not like '%increase monotonically%' then raise; end if;
  end;

  v_real_sequence := public.traderwin_reserve_mt5_command_sequence('REAL','mt5-real-account-1');
  v_digest := repeat('e',64);
  v_payload := jsonb_build_object(
    'protocolVersion','SHARED_MT5_V1','action','PREPARE',
    'commandId', v_real_id::text, 'accountMode', 'REAL',
    'accountRef', 'mt5-real-account-1', 'login', '987654',
    'server', 'Broker-Live', 'sequence', v_real_sequence::text,
    'idempotencyKey', 'real-preparation-only-1','payloadDigest',v_digest,'signature',repeat('c',64),
    'payload',jsonb_build_object('broker','MT5','accountMode','REAL',
      'accountRef','mt5-real-account-1','executionAuthorized',false)
  );
  v_row := public.traderwin_prepare_mt5_command(
    v_real_id, 'REAL', 'mt5-real-account-1', 987654, 'Broker-Live',
    v_real_sequence, 'real-preparation-only-1', v_digest,
    repeat('c',64), v_payload, now() + interval '2 minutes'
  );
  if v_row.account_mode <> 'REAL' or v_row.execution_authorized is not false
     or v_row.status <> 'PREPARED' then
    raise exception 'REAL command was not isolated as non-executable PREPARED';
  end if;

  if not exists (select 1 from public.mt5_execution_command_events
      where command_id = v_real_id and account_mode='REAL' and event_type='PREPARED')
     or not exists (select 1 from public.mt5_execution_commands
      where account_mode='DEMO' and account_ref='mt5-demo-account-1')
     or not exists (select 1 from public.mt5_execution_commands
      where account_mode='REAL' and account_ref='mt5-real-account-1')
     or exists (select 1 from public.mt5_execution_commands
      where account_mode='DEMO' and account_ref='mt5-real-account-1')
     or exists (select 1 from public.mt5_execution_commands
      where account_mode='REAL' and account_ref='mt5-demo-account-1') then
    raise exception 'DEMO/REAL command isolation failed';
  end if;
end
$$;
reset role;

do $$
begin
  if has_table_privilege('anon','public.mt5_execution_command_events','SELECT')
     or has_table_privilege('authenticated','public.mt5_execution_command_events','SELECT')
     or has_table_privilege('anon','public.mt5_execution_commands','SELECT')
     or has_table_privilege('authenticated','public.mt5_execution_commands','SELECT')
     or has_table_privilege('anon','public.mt5_execution_commands','INSERT')
     or has_table_privilege('authenticated','public.mt5_execution_commands','INSERT') then
    raise exception 'MT5 command ledger is exposed to browser roles';
  end if;
  if not has_table_privilege('service_role','public.mt5_execution_commands','SELECT') then
    raise exception 'Service role cannot inspect MT5 command ledger';
  end if;
  if has_function_privilege('anon','public.traderwin_prepare_mt5_command(uuid,text,text,bigint,text,bigint,text,text,text,jsonb,timestamp with time zone)','EXECUTE')
     or has_function_privilege('authenticated','public.traderwin_prepare_mt5_command(uuid,text,text,bigint,text,bigint,text,text,text,jsonb,timestamp with time zone)','EXECUTE')
     or not has_function_privilege('service_role','public.traderwin_prepare_mt5_command(uuid,text,text,bigint,text,bigint,text,text,text,jsonb,timestamp with time zone)','EXECUTE') then
    raise exception 'MT5 prepare RPC grants are not service-role-only';
  end if;
  if to_regprocedure('public.traderwin_claim_mt5_execution_commands(text,text,bigint,text)') is not null then
    raise exception 'MT5 terminal claim/poll RPC must remain absent until release review';
  end if;
end
$$;
