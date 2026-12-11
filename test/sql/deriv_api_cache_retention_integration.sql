-- Disposable PostgreSQL checks for Deriv API cache retention.
do $$
declare
  v_user uuid;
  v_removed integer;
begin
  perform set_config('request.jwt.claim.role','service_role',true);
  if not exists (
    select 1 from information_schema.columns
     where table_schema='public' and table_name='scalping_market_ticks'
       and column_name='expires_at' and is_nullable='NO'
  ) then raise exception 'Deriv market tick cache requires a non-null expiry'; end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema='public' and table_name='scalping_signal_events'
       and column_name='expires_at' and is_nullable='NO'
  ) then raise exception 'Deriv signal cache requires a non-null expiry'; end if;

  insert into public.scalping_market_ticks(
    instrument,provider_symbol,quote,bid,ask,quote_as_of,received_at,source,expires_at
  ) values ('TTL_TEST','TTL_TEST',100,99,101,now(),now(),'DERIV',now()-interval '1 minute')
  on conflict (instrument) do update set expires_at=excluded.expires_at;

  insert into public.scalping_signal_events(
    instrument,direction,confidence,entry,stop_loss,take_profit,risk_reward,
    reason,source,signal_as_of,candle_epoch,expires_at
  ) values ('TTL_TEST','BUY',70,100,99,102,2,'TTL test','DERIV',now(),extract(epoch from now())::bigint,now()-interval '1 minute')
  on conflict (instrument,candle_epoch,direction) do update set expires_at=excluded.expires_at;

  select public.prune_expired_deriv_api_cache() into v_removed;
  if v_removed < 2 then raise exception 'Expected expired Deriv quote and signal cache rows to be deleted, got %',v_removed; end if;
  if exists(select 1 from public.scalping_market_ticks where instrument='TTL_TEST') then
    raise exception 'Expired Deriv quote cache row was retained';
  end if;
  if exists(select 1 from public.scalping_signal_events where instrument='TTL_TEST') then
    raise exception 'Expired Deriv signal cache row was retained';
  end if;
  if has_function_privilege('anon','public.prune_expired_deriv_api_cache()','EXECUTE')
     or has_function_privilege('authenticated','public.prune_expired_deriv_api_cache()','EXECUTE') then
    raise exception 'Browser roles must not execute Deriv cache cleanup';
  end if;
  if not has_function_privilege('service_role','public.prune_expired_deriv_api_cache()','EXECUTE') then
    raise exception 'Service role must execute Deriv cache cleanup';
  end if;
end
$$;
