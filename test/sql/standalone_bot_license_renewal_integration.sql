\\set ON_ERROR_STOP on

do $$
declare
  v_original_order uuid;
  v_renewal_order uuid;
  v_license_id uuid;
  v_original_expiry timestamptz;
  v_new_expiry timestamptz;
  v_result jsonb;
  v_replay jsonb;
  v_key_hash text := repeat('a',64);
begin
  update public.bot_products
     set active=true, price_usd=75.00
   where product_code='MT5_GOLD_MONTHLY';
  if not found then raise exception 'TEST_SETUP_MONTHLY_PRODUCT_MISSING'; end if;

  insert into public.bot_license_orders(
    product_code,customer_name,customer_email,customer_phone,amount_kes,
    status,payment_phone
  ) values (
    'MT5_GOLD_MONTHLY','Renewal Test','renewal@example.test','254712345678',9000,
    'FULFILLED','254712345678'
  ) returning id into v_original_order;

  v_original_expiry := now()-interval '3 days';
  insert into public.bot_licenses(
    order_id,product_code,license_key_hash,license_type,status,expires_at,
    bound_mt5_login,bound_mt5_server
  ) values (
    v_original_order,'MT5_GOLD_MONTHLY',v_key_hash,'MONTHLY','EXPIRED',v_original_expiry,
    '12345678','Demo-Broker-01'
  ) returning id into v_license_id;

  insert into public.bot_license_orders(
    product_code,customer_name,customer_email,customer_phone,amount_kes,
    status,payment_phone,renewal_license_id
  ) values (
    'MT5_GOLD_MONTHLY','Renewal Test','renewal@example.test','254712345678',9000,
    'PAYMENT_PROCESSING','254712345678',v_license_id
  ) returning id into v_renewal_order;

  v_result := public.fulfill_standalone_bot_order(
    v_renewal_order,'RENEWAL-RECEIPT-001',9000,'254712345678',null,null,v_license_id
  );
  if v_result->>'status' <> 'RENEWED' then
    raise exception 'EXPECTED_RENEWED_RESULT_GOT_%',v_result->>'status';
  end if;

  select expires_at into v_new_expiry from public.bot_licenses where id=v_license_id;
  if v_new_expiry <= now()+interval '29 days' then
    raise exception 'EXPIRED_LICENSE_DID_NOT_RECEIVE_FULL_30_DAY_EXTENSION';
  end if;
  if not exists (
    select 1 from public.bot_licenses
     where id=v_license_id and status='ACTIVE'
       and license_key_hash=v_key_hash
       and bound_mt5_login='12345678'
       and bound_mt5_server='Demo-Broker-01'
  ) then raise exception 'RENEWAL_REPLACED_OR_UNBOUND_EXISTING_LICENSE'; end if;

  v_replay := public.fulfill_standalone_bot_order(
    v_renewal_order,'RENEWAL-RECEIPT-001',9000,'254712345678',null,null,v_license_id
  );
  if v_replay->>'status' <> 'ALREADY_FULFILLED' then
    raise exception 'REPLAY_NOT_IDEMPOTENT';
  end if;
  if (select count(*) from public.bot_license_renewal_events where order_id=v_renewal_order) <> 1 then
    raise exception 'RENEWAL_EVENT_NOT_UNIQUE';
  end if;
  if (select count(*) from public.bot_licenses where order_id=v_renewal_order) <> 0 then
    raise exception 'RENEWAL_CREATED_A_SECOND_LICENSE';
  end if;

  insert into public.bot_license_orders(
    product_code,customer_name,customer_email,customer_phone,amount_kes,
    status,payment_phone,renewal_license_id
  ) values (
    'MT5_GOLD_MONTHLY','Wrong Customer','attacker@example.test','254700000001',9000,
    'PAYMENT_PROCESSING','254700000001',v_license_id
  ) returning id into v_renewal_order;

  begin
    perform public.fulfill_standalone_bot_order(
      v_renewal_order,'RENEWAL-RECEIPT-002',9000,'254700000001',null,null,v_license_id
    );
    raise exception 'WRONG_CUSTOMER_RENEWAL_WAS_ACCEPTED';
  exception when others then
    if sqlerrm <> 'RENEWAL_CUSTOMER_MISMATCH' then raise; end if;
  end;

  raise notice 'Standalone monthly license renewal integration checks passed.';
end
$$;
