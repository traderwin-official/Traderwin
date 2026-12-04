-- PostgreSQL integration coverage for cumulative MT5 DEMO partial-fill evidence.
do $$
declare
  v_user uuid;
  v_id uuid;
begin
  perform set_config('request.jwt.claim.role','service_role',true);
  insert into auth.users default values returning id into v_user;

  insert into public.broker_execution_requests(
    provider_id,api_product,user_id,account_ref,account_mode,capability,
    request_id,idempotency_key,request_sha256,request_payload,state
  ) values (
    'sample-broker','Official Trading API',v_user,'demo-account-cumulative','DEMO',
    'PLACE_MARKET_ORDER','request-cumulative-1','idempotency-cumulative-0001',repeat('e',64),
    jsonb_build_object('requestId','request-cumulative-1','instrument','EURUSD','side','BUY','volume',0.1),
    'SUBMITTED'
  ) returning id into v_id;

  update public.broker_execution_requests set
    state='PARTIALLY_RECONCILED',provider_order_id='broker-order-cumulative',
    provider_deal_id='201',provider_status='PARTIALLY_FILLED',
    cumulative_filled_volume=0.04,cumulative_fill_value=0.044,
    cumulative_deal_tickets=array['201'],
    partial_reconciliation_evidence_sha256=repeat('a',64),
    partial_reconciled_at=now()
  where id=v_id;

  if not exists(select 1 from public.broker_execution_requests where id=v_id
    and state='PARTIALLY_RECONCILED' and cumulative_filled_volume=0.04
    and cumulative_deal_tickets=array['201']) then
    raise exception 'First cumulative partial fill did not persist';
  end if;

  begin
    update public.broker_execution_requests set partial_reconciliation_evidence_sha256=repeat('f',64)
    where id=v_id;
    raise exception 'Partial evidence rewrite without new fills unexpectedly succeeded';
  exception when raise_exception then
    if sqlerrm='Partial evidence rewrite without new fills unexpectedly succeeded' then raise; end if;
  end;

  begin
    update public.broker_execution_requests set
      cumulative_filled_volume=0.02,cumulative_fill_value=0.022
    where id=v_id;
    raise exception 'Cumulative fill volume regression unexpectedly succeeded';
  exception when raise_exception then
    if sqlerrm='Cumulative fill volume regression unexpectedly succeeded' then raise; end if;
  end;

  begin
    update public.broker_execution_requests set cumulative_deal_tickets=array['202'] where id=v_id;
    raise exception 'Dropping a previously confirmed deal ticket unexpectedly succeeded';
  exception when raise_exception then
    if sqlerrm='Dropping a previously confirmed deal ticket unexpectedly succeeded' then raise; end if;
  end;

  update public.broker_execution_requests set
    provider_deal_id='201,202',cumulative_filled_volume=0.1,
    cumulative_fill_value=0.110012,cumulative_deal_tickets=array['201','202'],
    partial_reconciliation_evidence_sha256=repeat('b',64),partial_reconciled_at=now()
  where id=v_id;

  begin
    update public.broker_execution_requests set cumulative_deal_tickets=array['201','202','202'] where id=v_id;
    raise exception 'Duplicate cumulative deal tickets unexpectedly succeeded';
  exception when check_violation then null;
  end;

  begin
    update public.broker_execution_requests set cumulative_deal_tickets=array['201','202','not-a-ticket'] where id=v_id;
    raise exception 'Malformed cumulative deal ticket unexpectedly succeeded';
  exception when check_violation then null;
  end;

  update public.broker_execution_requests set
    state='RECONCILED',provider_status='FILLED',
    reconciliation_evidence_sha256=repeat('c',64),reconciled_at=now()
  where id=v_id;

  begin
    update public.broker_execution_requests set
      state='RECONCILED',provider_status='FILLED',
      reconciliation_evidence_sha256=repeat('d',64),reconciled_at=now(),
      partial_reconciliation_evidence_sha256=repeat('f',64)
    where id=v_id;
    raise exception 'Finalization with rewritten partial evidence unexpectedly succeeded';
  exception when raise_exception then
    if sqlerrm='Finalization with rewritten partial evidence unexpectedly succeeded' then raise; end if;
  end;

  if not exists(select 1 from public.broker_execution_requests where id=v_id
    and state='RECONCILED' and cumulative_filled_volume=0.1
    and cardinality(cumulative_deal_tickets)=2) then
    raise exception 'Final cumulative fill reconciliation did not persist';
  end if;

  begin
    update public.broker_execution_requests set cumulative_filled_volume=0.09 where id=v_id;
    raise exception 'Final cumulative fill evidence unexpectedly changed';
  exception when raise_exception then
    if sqlerrm='Final cumulative fill evidence unexpectedly changed' then raise; end if;
  end;
end
$$;
