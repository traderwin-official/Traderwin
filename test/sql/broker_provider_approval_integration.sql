-- Disposable PostgreSQL integration tests for broker provider approvals.
do $$
declare
  v_user uuid;
  v_approval uuid;
  v_count integer;
begin
  perform set_config('request.jwt.claim.role','service_role',true);
  insert into auth.users default values returning id into v_user;

  insert into public.broker_provider_approvals(
    provider_id,api_product,integration_method,approval_status,jurisdiction,
    terms_url,api_docs_url,updated_by
  ) values (
    'sample-broker','Official Trading API','OFFICIAL_API','REVIEW_REQUIRED','KE',
    'https://broker.example/terms','https://broker.example/docs',v_user
  ) returning id into v_approval;

  select count(*) into v_count from public.broker_provider_approval_audit
   where approval_id=v_approval and operation='INSERT';
  if v_count<>1 then raise exception 'Expected broker approval insert audit, got %',v_count; end if;

  update public.broker_provider_approvals
     set approval_status='DEMO_ONLY', reviewed_at=now()-interval '1 day',
         expires_at=now()+interval '30 days', evidence_sha256=repeat('a',64),
         automated_trading_allowed=true, third_party_automation_allowed=true,
         account_modes=array['DEMO'], capabilities=array['PLACE_MARKET_ORDER'],
         instruments=array['EURUSD'], order_types=array['MARKET'],
         reviewed_by=v_user, updated_by=v_user, updated_at=now()
   where id=v_approval;

  if not public.broker_provider_capability_is_approved(
    'sample-broker','Official Trading API','KE','DEMO',
    'PLACE_MARKET_ORDER','EURUSD','MARKET'
  ) then raise exception 'Expected approved DEMO broker capability'; end if;
  if public.broker_provider_capability_is_approved(
    'sample-broker','Official Trading API','KE','REAL',
    'PLACE_MARKET_ORDER','EURUSD','MARKET'
  ) then raise exception 'DEMO_ONLY approval must not authorize REAL'; end if;
  if public.broker_provider_capability_is_approved(
    'sample-broker','Official Trading API','KE','DEMO',
    'MODIFY_POSITION','EURUSD','MARKET'
  ) then raise exception 'Unlisted broker capability must be denied'; end if;

  select count(*) into v_count from public.broker_provider_approval_audit
   where approval_id=v_approval and operation='UPDATE'
     and old_record->>'approval_status'='REVIEW_REQUIRED'
     and new_record->>'approval_status'='DEMO_ONLY'
     and actor_user_id=v_user;
  if v_count<>1 then raise exception 'Expected broker permission audit, got %',v_count; end if;

  if not (select relrowsecurity from pg_class where oid='public.broker_provider_approvals'::regclass) then
    raise exception 'Broker approvals must have RLS enabled';
  end if;
  if not (select relrowsecurity from pg_class where oid='public.broker_provider_approval_audit'::regclass) then
    raise exception 'Broker approval audit must have RLS enabled';
  end if;
  if has_table_privilege('anon','public.broker_provider_approvals','SELECT')
     or has_table_privilege('authenticated','public.broker_provider_approvals','SELECT')
     or has_table_privilege('anon','public.broker_provider_approval_audit','SELECT')
     or has_table_privilege('authenticated','public.broker_provider_approval_audit','SELECT') then
    raise exception 'Browser roles must not read broker approvals or audit records';
  end if;
  if not has_function_privilege('anon','public.broker_provider_capability_is_approved(text,text,text,text,text,text,text)','EXECUTE') is false
     or has_function_privilege('authenticated','public.broker_provider_capability_is_approved(text,text,text,text,text,text,text)','EXECUTE') then
    raise exception 'Browser roles must not execute broker permission checks';
  end if;
  if not has_function_privilege('service_role','public.broker_provider_capability_is_approved(text,text,text,text,text,text,text)','EXECUTE') then
    raise exception 'Service role must execute broker permission checks';
  end if;
  if not has_table_privilege('service_role','public.broker_provider_approvals','UPDATE')
     or not has_table_privilege('service_role','public.broker_provider_approval_audit','SELECT') then
    raise exception 'Service role privileges are incomplete';
  end if;

  begin
    insert into public.broker_provider_approvals(
      provider_id,api_product,integration_method,approval_status,jurisdiction,
      terms_url,api_docs_url,reviewed_at,expires_at,evidence_sha256,reviewed_by,
      automated_trading_allowed,third_party_automation_allowed,account_modes
    ) values (
      'invalid-real','Trading API','OFFICIAL_API','DEMO_ONLY','KE',
      'https://broker.example/terms','https://broker.example/docs',now()-interval '1 day',
      now()+interval '1 day',repeat('b',64),v_user,true,true,array['DEMO','REAL']
    );
    raise exception 'DEMO_ONLY must never allow REAL execution';
  exception when check_violation then
    null;
  end;
end
$$;
