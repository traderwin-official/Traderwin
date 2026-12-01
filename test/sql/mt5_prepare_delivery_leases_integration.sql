\set ON_ERROR_STOP on
set role service_role;
do $$
declare
  v_demo_id uuid := gen_random_uuid();
  v_demo_sequence bigint;
  v_demo_digest text := repeat('1',64);
  v_demo_payload jsonb;
  v_first record;
  v_second record;
  v_real_id uuid := gen_random_uuid();
  v_real_sequence bigint;
  v_real_digest text := repeat('2',64);
  v_real_payload jsonb;
  v_count integer;
  v_ack boolean;
begin
  v_demo_sequence := public.traderwin_reserve_mt5_command_sequence('DEMO','mt5-queue-demo-1');
  v_demo_payload := jsonb_build_object(
    'protocolVersion','SHARED_MT5_V1','action','PREPARE',
    'commandId',v_demo_id::text,'accountMode','DEMO',
    'accountRef','mt5-queue-demo-1','login','123456',
    'server','Broker-Demo','sequence',v_demo_sequence::text,
    'idempotencyKey','queue-demo-first','payloadDigest',v_demo_digest,
    'signature',repeat('c',64),
    'payload',jsonb_build_object('broker','MT5','accountMode','DEMO',
      'accountRef','mt5-queue-demo-1','executionAuthorized',false)
  );
  perform public.traderwin_prepare_mt5_command(
    v_demo_id,'DEMO','mt5-queue-demo-1',123456,'Broker-Demo',
    v_demo_sequence,'queue-demo-first',v_demo_digest,repeat('c',64),
    v_demo_payload,now() + interval '2 minutes'
  );

  select * into v_first from public.traderwin_claim_mt5_prepare_commands(
    'DEMO','mt5-queue-demo-1',123456,'Broker-Demo','terminal-demo-01',20,5
  );
  if not found or v_first.command_id <> v_demo_id
     or v_first.payload_digest <> v_demo_digest
     or v_first.delivery_attempt <> 1
     or v_first.lease_id is null then
    raise exception 'MT5 DEMO PREPARE command was not leased to its exact terminal';
  end if;

  select count(*) into v_count from public.traderwin_claim_mt5_prepare_commands(
    'DEMO','mt5-queue-demo-1',123456,'Broker-Demo','terminal-demo-01',20,5
  );
  if v_count <> 0 then
    raise exception 'An active MT5 delivery lease was claimed twice';
  end if;

  select count(*) into v_count from public.traderwin_claim_mt5_prepare_commands(
    'DEMO','mt5-queue-demo-1',999999,'Broker-Demo','wrong-login-terminal',20,5
  );
  if v_count <> 0 then
    raise exception 'MT5 command was delivered to a different login';
  end if;

  begin
    perform public.traderwin_ack_mt5_prepare_delivery(
      v_demo_id,'DEMO','mt5-queue-demo-1',123456,'Broker-Demo',
      'wrong-terminal',v_first.lease_id,v_demo_digest
    );
    raise exception 'MT5 delivery accepted acknowledgement from another terminal';
  exception when others then
    if sqlerrm not like '%not owned by an active lease%' then raise; end if;
  end;

  v_ack := public.traderwin_ack_mt5_prepare_delivery(
    v_demo_id,'DEMO','mt5-queue-demo-1',123456,'Broker-Demo',
    'terminal-demo-01',v_first.lease_id,v_demo_digest
  );
  if v_ack is not true then raise exception 'MT5 terminal-local acknowledgement failed'; end if;

  -- Exact acknowledgement retry is idempotent; acknowledged commands are not redelivered.
  if public.traderwin_ack_mt5_prepare_delivery(
    v_demo_id,'DEMO','mt5-queue-demo-1',123456,'Broker-Demo',
    'terminal-demo-01',v_first.lease_id,v_demo_digest
  ) is not true then
    raise exception 'Exact MT5 delivery acknowledgement retry was not idempotent';
  end if;
  select count(*) into v_count from public.traderwin_claim_mt5_prepare_commands(
    'DEMO','mt5-queue-demo-1',123456,'Broker-Demo','terminal-demo-01',20,5
  );
  if v_count <> 0 then raise exception 'Acknowledged MT5 command was redelivered'; end if;

  -- A second command demonstrates lease recovery after a terminal disconnect.
  v_demo_sequence := public.traderwin_reserve_mt5_command_sequence('DEMO','mt5-queue-demo-1');
  v_demo_id := gen_random_uuid();
  v_demo_digest := repeat('3',64);
  v_demo_payload := jsonb_build_object(
    'protocolVersion','SHARED_MT5_V1','action','PREPARE',
    'commandId',v_demo_id::text,'accountMode','DEMO',
    'accountRef','mt5-queue-demo-1','login','123456',
    'server','Broker-Demo','sequence',v_demo_sequence::text,
    'idempotencyKey','queue-demo-recovery','payloadDigest',v_demo_digest,
    'signature',repeat('d',64),
    'payload',jsonb_build_object('broker','MT5','accountMode','DEMO',
      'accountRef','mt5-queue-demo-1','executionAuthorized',false)
  );
  perform public.traderwin_prepare_mt5_command(
    v_demo_id,'DEMO','mt5-queue-demo-1',123456,'Broker-Demo',
    v_demo_sequence,'queue-demo-recovery',v_demo_digest,repeat('d',64),
    v_demo_payload,now() + interval '2 minutes'
  );
  select * into v_first from public.traderwin_claim_mt5_prepare_commands(
    'DEMO','mt5-queue-demo-1',123456,'Broker-Demo','terminal-demo-01',10,5
  );
  if not found or v_first.delivery_attempt <> 1 then
    raise exception 'Initial MT5 delivery lease was not created';
  end if;

  reset role;
  update public.mt5_execution_command_deliveries
     set lease_expires_at = now() - interval '1 second'
   where command_id = v_demo_id;
  set role service_role;

  select * into v_second from public.traderwin_claim_mt5_prepare_commands(
    'DEMO','mt5-queue-demo-1',123456,'Broker-Demo','terminal-demo-02',10,5
  );
  if not found or v_second.delivery_attempt <> 2
     or v_second.lease_id = v_first.lease_id then
    raise exception 'Expired MT5 delivery lease was not safely reclaimed';
  end if;

  begin
    perform public.traderwin_ack_mt5_prepare_delivery(
      v_demo_id,'DEMO','mt5-queue-demo-1',123456,'Broker-Demo',
      'terminal-demo-01',v_first.lease_id,v_demo_digest
    );
    raise exception 'Superseded MT5 delivery lease acknowledged successfully';
  exception when others then
    if sqlerrm not like '%not owned by an active lease%' then raise; end if;
  end;

  if public.traderwin_ack_mt5_prepare_delivery(
    v_demo_id,'DEMO','mt5-queue-demo-1',123456,'Broker-Demo',
    'terminal-demo-02',v_second.lease_id,v_demo_digest
  ) is not true then
    raise exception 'Reclaimed MT5 delivery lease could not be acknowledged';
  end if;

  -- REAL uses the same PREPARE queue protocol but cannot cross into DEMO.
  v_real_sequence := public.traderwin_reserve_mt5_command_sequence('REAL','mt5-queue-real-1');
  v_real_payload := jsonb_build_object(
    'protocolVersion','SHARED_MT5_V1','action','PREPARE',
    'commandId',v_real_id::text,'accountMode','REAL',
    'accountRef','mt5-queue-real-1','login','987654',
    'server','Broker-Live','sequence',v_real_sequence::text,
    'idempotencyKey','queue-real-first','payloadDigest',v_real_digest,
    'signature',repeat('e',64),
    'payload',jsonb_build_object('broker','MT5','accountMode','REAL',
      'accountRef','mt5-queue-real-1','executionAuthorized',false)
  );
  perform public.traderwin_prepare_mt5_command(
    v_real_id,'REAL','mt5-queue-real-1',987654,'Broker-Live',
    v_real_sequence,'queue-real-first',v_real_digest,repeat('e',64),
    v_real_payload,now() + interval '2 minutes'
  );

  select count(*) into v_count from public.traderwin_claim_mt5_prepare_commands(
    'DEMO','mt5-queue-real-1',987654,'Broker-Live','terminal-real-01',20,5
  );
  if v_count <> 0 then raise exception 'REAL MT5 command crossed into DEMO mode'; end if;

  select * into v_first from public.traderwin_claim_mt5_prepare_commands(
    'REAL','mt5-queue-real-1',987654,'Broker-Live','terminal-real-01',20,5
  );
  if not found or v_first.command_id <> v_real_id
     or v_first.delivery_attempt <> 1 then
    raise exception 'REAL MT5 PREPARE queue was not isolated to its exact terminal';
  end if;
  if public.traderwin_ack_mt5_prepare_delivery(
    v_real_id,'REAL','mt5-queue-real-1',987654,'Broker-Live',
    'terminal-real-01',v_first.lease_id,v_real_digest
  ) is not true then
    raise exception 'REAL MT5 terminal-local PREPARE acknowledgement failed';
  end if;
end;
$$;
reset role;

do $$
declare
  v_browser_access boolean;
  v_service_access boolean;
begin
  select
    has_table_privilege('anon','public.mt5_execution_command_deliveries','SELECT')
    or has_table_privilege('authenticated','public.mt5_execution_command_deliveries','SELECT')
    or has_table_privilege('anon','public.mt5_execution_command_delivery_events','SELECT')
    or has_table_privilege('authenticated','public.mt5_execution_command_delivery_events','SELECT')
    or has_function_privilege('anon','public.traderwin_claim_mt5_prepare_commands(text,text,bigint,text,text,integer,integer)','EXECUTE')
    or has_function_privilege('authenticated','public.traderwin_claim_mt5_prepare_commands(text,text,bigint,text,text,integer,integer)','EXECUTE')
    or has_function_privilege('anon','public.traderwin_ack_mt5_prepare_delivery(uuid,text,text,bigint,text,text,uuid,text)','EXECUTE')
    or has_function_privilege('authenticated','public.traderwin_ack_mt5_prepare_delivery(uuid,text,text,bigint,text,text,uuid,text)','EXECUTE')
    into v_browser_access;
  select
    has_function_privilege('service_role','public.traderwin_claim_mt5_prepare_commands(text,text,bigint,text,text,integer,integer)','EXECUTE')
    and has_function_privilege('service_role','public.traderwin_ack_mt5_prepare_delivery(uuid,text,text,bigint,text,text,uuid,text)','EXECUTE')
    into v_service_access;
  if v_browser_access then
    raise exception 'MT5 PREPARE delivery queue is exposed to browser roles';
  end if;
  if not v_service_access then
    raise exception 'Service role cannot use the MT5 PREPARE delivery queue';
  end if;
end;
$$;
