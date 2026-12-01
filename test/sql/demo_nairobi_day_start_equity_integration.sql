-- Integration test for the Nairobi day-start DEMO equity migration.
-- Runs only in disposable PostgreSQL CI, never against production.
do $$
declare
  v_user uuid;
  v_session uuid;
  v_trade uuid;
  v_result jsonb;
  v_status text;
  v_day_start_balance numeric(18,2);
  v_account_balance numeric(18,2);
  v_new_session uuid;
begin
  perform set_config('request.jwt.claim.role','service_role',true);
  insert into auth.users default values returning id into v_user;

  insert into public.demo_paper_sessions(
    user_id,broker,broker_account_ref,instrument,strategy,timeframe,status,
    starting_balance,current_balance,risk_per_trade_pct,max_daily_loss_pct
  ) values (
    v_user,'DERIV','DAYSTART:'||v_user,'EURUSD','MULTI_CONFIRMATION_V1','M15','RUNNING',
    10000,10000,0.25,1.00
  ) returning id into v_session;

  select public.open_demo_paper_trade(
    v_user,v_session,'EURUSD','BUY',1.10000,1.09000,1.13000,
    2500,25,0.25,1,'DERIV',now(),'MANUAL'
  ) into v_result;
  if coalesce((v_result->>'ok')::boolean,false) is not true then
    raise exception 'Expected DEMO paper position to open: %',v_result;
  end if;
  v_trade := (v_result->>'trade_id')::uuid;

  -- A +$75 realization followed by a -$150 realization is a net -$75
  -- day drawdown, not a gross -$150 loss. A 1% limit on $10,000 is $100.
  update public.demo_paper_trades set realized_pnl_usd=75 where id=v_trade;
  update public.demo_paper_trades set realized_pnl_usd=-75 where id=v_trade;

  select status into v_status from public.demo_paper_sessions where id=v_session;
  if v_status <> 'RUNNING' then
    raise exception 'Net -$75 should remain below the $100 daily limit, got %',v_status;
  end if;

  select public.get_demo_paper_day_start_balance(v_user) into v_day_start_balance;
  select public.get_demo_paper_account_balance(v_user) into v_account_balance;
  if v_day_start_balance <> 10000 or v_account_balance <> 9925 then
    raise exception 'Incorrect reconstructed DEMO balances: day_start %, current %',
      v_day_start_balance,v_account_balance;
  end if;

  -- A further -$50 realization takes the net day drawdown to $125 and must
  -- lock the session atomically.
  update public.demo_paper_trades set realized_pnl_usd=-125 where id=v_trade;
  select status into v_status from public.demo_paper_sessions where id=v_session;
  if v_status <> 'RISK_LOCKED' then
    raise exception 'Net -$125 must lock against the $100 daily limit, got %',v_status;
  end if;

  -- Stop the locked session before creating a second active session; the
  -- platform intentionally permits only one active session per user.
  update public.demo_paper_sessions
     set status='STOPPED',stopped_at=now()
   where id=v_session;

  -- A new session's own old starting_balance must not inflate the daily limit:
  -- the same $10,000 account day-start equity is the shared baseline.
  insert into public.demo_paper_sessions(
    user_id,broker,broker_account_ref,instrument,strategy,timeframe,status,
    starting_balance,current_balance,risk_per_trade_pct,max_daily_loss_pct
  ) values (
    v_user,'DERIV','DAYSTART:'||v_user,'EURUSD','MULTI_CONFIRMATION_V1','M15','RUNNING',
    50000,50000,0.25,1.00
  ) returning id into v_new_session;
  select status into v_status from public.demo_paper_sessions where id=v_new_session;
  if v_status <> 'RISK_LOCKED' then
    raise exception 'New session bypassed account day-start drawdown lock: %',v_status;
  end if;
end
$$;
