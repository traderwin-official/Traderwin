do $$
declare
 v_user uuid;
 v_id uuid;
 v_count integer;
begin
 perform set_config('request.jwt.claim.role','service_role',true);
 insert into auth.users default values returning id into v_user;
 insert into public.broker_execution_requests(
  provider_id,api_product,user_id,account_ref,account_mode,capability,
  request_id,idempotency_key,request_sha256,request_payload,state
 ) values (
  'sample-broker','Official Trading API',v_user,'demo-account-1','DEMO',
  'PLACE_MARKET_ORDER','request-1','idempotency-key-0001',repeat('a',64),
  jsonb_build_object('requestId','request-1','instrument','EURUSD','side','BUY','volume',0.1),
  'DISPATCHING'
 ) returning id into v_id;
 select count(*) into v_count from public.broker_execution_requests
  where provider_id='sample-broker' and api_product='Official Trading API'
   and account_ref='demo-account-1' and idempotency_key='idempotency-key-0001';
 if v_count<>1 then raise exception 'Execution idempotency ledger insert failed'; end if;
 update public.broker_execution_requests set state='SUBMITTED',provider_order_id='broker-order-1',updated_at=now()
  where id=v_id;
 if not exists(select 1 from public.broker_execution_requests where id=v_id and state='SUBMITTED' and provider_order_id='broker-order-1') then
  raise exception 'Execution state transition failed';
 end if;
 begin
  update public.broker_execution_requests set state='DISPATCHING' where id=v_id;
  raise exception 'Execution state downgrade unexpectedly succeeded';
 exception when raise_exception then
  if sqlerrm='Execution state downgrade unexpectedly succeeded' then raise; end if;
 end;
 begin
  update public.broker_execution_requests set state='RECONCILED',provider_status='FILLED' where id=v_id;
  raise exception 'Reconciliation without evidence unexpectedly succeeded';
 exception when check_violation or raise_exception then
  if sqlerrm='Reconciliation without evidence unexpectedly succeeded' then raise; end if;
 end;
 update public.broker_execution_requests set state='RECONCILED',provider_status='FILLED',
  reconciliation_evidence_sha256=repeat('c',64),reconciled_at=now(),updated_at=now()
  where id=v_id;
 if not exists(select 1 from public.broker_execution_requests where id=v_id and state='RECONCILED'
   and reconciliation_evidence_sha256=repeat('c',64) and reconciled_at is not null) then
  raise exception 'Evidence-backed reconciliation did not persist';
 end if;
 begin
  update public.broker_execution_requests set request_payload=jsonb_build_object('tampered',true) where id=v_id;
  raise exception 'Immutable request payload unexpectedly changed';
 exception when raise_exception then
  if sqlerrm='Immutable request payload unexpectedly changed' then raise; end if;
 end;
 begin
  update public.broker_execution_requests set reconciliation_evidence_sha256=repeat('d',64) where id=v_id;
  raise exception 'Immutable reconciliation evidence unexpectedly changed';
 exception when raise_exception then
  if sqlerrm='Immutable reconciliation evidence unexpectedly changed' then raise; end if;
 end;
 begin
  insert into public.broker_execution_requests(
   provider_id,api_product,user_id,account_ref,account_mode,capability,
   request_id,idempotency_key,request_sha256,request_payload,state
  ) values (
   'sample-broker','Official Trading API',v_user,'demo-account-1','DEMO',
   'PLACE_MARKET_ORDER','request-2','idempotency-key-0001',repeat('b',64),
   jsonb_build_object('requestId','request-2'),'DISPATCHING'
  );
  raise exception 'Duplicate idempotency key unexpectedly inserted';
 exception when unique_violation then null;
 end;
 if not (select relrowsecurity from pg_class where oid='public.broker_execution_requests'::regclass) then
  raise exception 'Execution ledger RLS must be enabled';
 end if;
 if has_table_privilege('anon','public.broker_execution_requests','SELECT')
    or has_table_privilege('authenticated','public.broker_execution_requests','SELECT') then
  raise exception 'Browser roles must not access broker execution ledger';
 end if;
 if not has_table_privilege('service_role','public.broker_execution_requests','UPDATE') then
  raise exception 'Service role must update broker execution ledger';
 end if;
end
$$;
