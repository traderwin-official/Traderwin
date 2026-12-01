-- Use the member's actual DEMO account equity at the start of the Nairobi
-- trading day, not the balance captured when an individual session was opened.
-- The account ledger is 10,000 USD plus cumulative realized P/L. Subtracting
-- today's append-only realization deltas reconstructs the opening-day balance,
-- including across multiple sessions and trades partially realized today.

begin;

create or replace function public.get_demo_paper_day_start_balance(p_user_id uuid)
returns numeric(18,2)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_day_start timestamptz;
  v_current_balance numeric(18,2);
  v_today_realized numeric(18,2);
begin
  if auth.role() is distinct from 'service_role' or p_user_id is null then
    raise exception 'Service role required';
  end if;

  v_day_start := date_trunc('day', now() at time zone 'Africa/Nairobi')
    at time zone 'Africa/Nairobi';

  v_current_balance := public.get_demo_paper_account_balance(p_user_id);

  select coalesce(sum(realized_pnl_delta_usd), 0)
    into v_today_realized
    from public.demo_paper_realized_events
   where user_id = p_user_id
     and realized_at >= v_day_start;

  return greatest(0, round(v_current_balance - v_today_realized, 2));
end;
$$;

revoke all on function public.get_demo_paper_day_start_balance(uuid)
  from public, anon, authenticated;
grant execute on function public.get_demo_paper_day_start_balance(uuid)
  to service_role;

comment on function public.get_demo_paper_day_start_balance(uuid) is
'Returns DEMO account equity at the start of the current Africa/Nairobi trading day, reconstructed from the account balance and append-only realized P/L events. Service-role only.';

-- Patch existing security-definer routines without duplicating their other
-- safety checks. Every replacement is asserted so schema drift fails closed.
do $migration$
declare
  v_oid oid;
  v_before text;
  v_after text;
begin
  -- New-session daily loss lock.
  v_oid := to_regprocedure('public.guard_new_demo_paper_session_daily_loss()');
  if v_oid is null then raise exception 'Missing daily-loss session guard'; end if;
  v_before := pg_get_functiondef(v_oid);
  v_after := regexp_replace(
    v_before,
    'select\s+greatest\(0,\s*-coalesce\(sum\(least\(realized_pnl_delta_usd,\s*0\)\),\s*0\)\)\s+into\s+v_daily_loss\s+from\s+public\.demo_paper_realized_events\s+where\s+user_id\s*=\s*new\.user_id\s+and\s+realized_at\s*>=\s*v_day_start\s*;',
    'v_daily_loss := greatest(0, round(public.get_demo_paper_day_start_balance(new.user_id) - public.get_demo_paper_account_balance(new.user_id), 2));',
    'gi'
  );
  if v_after = v_before then raise exception 'Could not patch DEMO net day-start drawdown'; end if;
  v_before := v_after;
  v_after := regexp_replace(
    v_before,
    'new\.starting_balance\s*\*\s*new\.max_daily_loss_pct\s*/\s*100',
    'public.get_demo_paper_day_start_balance(new.user_id) * new.max_daily_loss_pct / 100',
    'gi'
  );
  if v_after = v_before then raise exception 'Could not patch new-session daily-loss baseline'; end if;
  execute v_after;

  -- Every active session is locked in the same transaction as a realized P/L
  -- update once the account-wide daily loss threshold is reached.
  v_oid := to_regprocedure('public.record_demo_paper_realized_event()');
  if v_oid is null then raise exception 'Missing realized-event trigger function'; end if;
  v_before := pg_get_functiondef(v_oid);
  -- Use net account drawdown from today's opening balance. Gross losses alone
  -- would ignore same-day gains and could lock a recovered account too early.
  v_after := regexp_replace(
    v_before,
    'select\s+greatest\(0,-coalesce\(sum\(least\(realized_pnl_delta_usd,0\)\),0\)\)\s+into\s+v_daily_loss\s+from\s+public\.demo_paper_realized_events\s+where\s+user_id\s*=\s*new\.user_id\s+and\s+realized_at\s*>=\s*v_day_start\s*;',
    'v_daily_loss := greatest(0, round(public.get_demo_paper_day_start_balance(new.user_id) - public.get_demo_paper_account_balance(new.user_id), 2));',
    'gi'
  );
  if v_after = v_before then raise exception 'Could not patch realized-event net daily drawdown'; end if;
  v_before := v_after;
  v_after := regexp_replace(
    v_before,
    'starting_balance\s*\*\s*max_daily_loss_pct\s*/\s*100',
    'public.get_demo_paper_day_start_balance(new.user_id) * max_daily_loss_pct / 100',
    'gi'
  );
  if v_after = v_before then raise exception 'Could not patch realized-event daily-loss baseline'; end if;
  execute v_after;

  -- General DEMO trade and pending-batch aggregate-risk budgets are measured
  -- against today's opening account equity, not an old session's initial balance.
  v_oid := to_regprocedure('public.guard_demo_paper_trade_risk_budget()');
  if v_oid is null then raise exception 'Missing DEMO trade risk guard'; end if;
  v_before := pg_get_functiondef(v_oid);
  v_after := regexp_replace(
    v_before,
    'select\s+greatest\(0,\s*-coalesce\(sum\(least\(realized_pnl_delta_usd,\s*0\)\),\s*0\)\)\s+into\s+v_daily_loss\s+from\s+public\.demo_paper_realized_events\s+where\s+user_id\s*=\s*new\.user_id\s+and\s+realized_at\s*>=\s*v_day_start\s*;',
    'v_daily_loss := greatest(0, round(public.get_demo_paper_day_start_balance(new.user_id) - public.get_demo_paper_account_balance(new.user_id), 2));',
    'gi'
  );
  if v_after = v_before then raise exception 'Could not patch DEMO net day-start drawdown'; end if;
  v_before := v_after;
  v_after := regexp_replace(
    v_before,
    'v_session\.starting_balance\s*\*\s*least\(v_session\.max_total_open_risk_pct,\s*1\.00\)\s*/\s*100',
    'public.get_demo_paper_day_start_balance(new.user_id) * least(v_session.max_total_open_risk_pct, 1.00) / 100',
    'gi'
  );
  if v_after = v_before then raise exception 'Could not patch DEMO trade risk budget baseline'; end if;
  execute v_after;

  v_oid := to_regprocedure('public.guard_demo_manual_batch_risk_budget()');
  if v_oid is null then raise exception 'Missing manual batch risk guard'; end if;
  v_before := pg_get_functiondef(v_oid);
  v_after := regexp_replace(
    v_before,
    'select\s+greatest\(0,\s*-coalesce\(sum\(least\(realized_pnl_delta_usd,\s*0\)\),\s*0\)\)\s+into\s+v_daily_loss\s+from\s+public\.demo_paper_realized_events\s+where\s+user_id\s*=\s*new\.user_id\s+and\s+realized_at\s*>=\s*v_day_start\s*;',
    'v_daily_loss := greatest(0, round(public.get_demo_paper_day_start_balance(new.user_id) - public.get_demo_paper_account_balance(new.user_id), 2));',
    'gi'
  );
  if v_after = v_before then raise exception 'Could not patch DEMO net day-start drawdown'; end if;
  v_before := v_after;
  v_after := regexp_replace(
    v_before,
    'v_session\.starting_balance\s*\*\s*least\(v_session\.max_total_open_risk_pct,\s*1\.00\)\s*/\s*100',
    'public.get_demo_paper_day_start_balance(new.user_id) * least(v_session.max_total_open_risk_pct, 1.00) / 100',
    'gi'
  );
  if v_after = v_before then raise exception 'Could not patch manual batch risk budget baseline'; end if;
  execute v_after;

  -- Scalping entry reservation: both the daily-loss threshold and the
  -- remaining daily portfolio-risk budget use the same day-start equity.
  v_oid := to_regprocedure('public.open_demo_scalping_paper_trade_batch(uuid,uuid,jsonb,timestamptz,text)');
  if v_oid is null then raise exception 'Missing atomic scalping batch entry function'; end if;
  v_before := pg_get_functiondef(v_oid);
  v_after := regexp_replace(
    v_before,
    'select\s+greatest\(0,\s*-coalesce\(sum\(least\(realized_pnl_delta_usd,\s*0\)\),\s*0\)\)\s+into\s+v_daily_loss\s+from\s+public\.demo_paper_realized_events\s+where\s+user_id\s*=\s*p_user_id\s+and\s+realized_at\s*>=\s*date_trunc\(''day'',\s*now\(\)\s+at\s+time\s+zone\s+''Africa/Nairobi''\)\s+at\s+time\s+zone\s+''Africa/Nairobi''\s*;',
    'v_daily_loss := greatest(0, round(public.get_demo_paper_day_start_balance(p_user_id) - public.get_demo_paper_account_balance(p_user_id), 2));',
    'gi'
  );
  if v_after = v_before then raise exception 'Could not patch DEMO net day-start drawdown'; end if;
  v_before := v_after;
  v_after := regexp_replace(
    v_before,
    'v_session\.starting_balance\s*\*\s*least\(v_preference\.max_daily_loss_pct,\s*1\.00\)\s*/\s*100',
    'public.get_demo_paper_day_start_balance(p_user_id) * least(v_preference.max_daily_loss_pct, 1.00) / 100',
    'gi'
  );
  v_after := regexp_replace(
    v_after,
    'v_session\.starting_balance\s*\*\s*0\.01',
    'public.get_demo_paper_day_start_balance(p_user_id) * 0.01',
    'gi'
  );
  if v_after = v_before then raise exception 'Could not patch scalping daily equity baseline'; end if;
  execute v_after;

  -- Full-position scalping exits also evaluate the same account-wide daily
  -- threshold. The lease-fenced wrapper continues to call this routine.
  v_oid := to_regprocedure('public.close_demo_scalping_paper_trade(uuid,uuid,text,numeric,numeric,text,timestamptz)');
  if v_oid is null then raise exception 'Missing scalping full-position exit function'; end if;
  v_before := pg_get_functiondef(v_oid);
  v_after := regexp_replace(
    v_before,
    'starting_balance\s*\*\s*max_daily_loss_pct\s*/\s*100',
    'public.get_demo_paper_day_start_balance(p_user_id) * max_daily_loss_pct / 100',
    'gi'
  );
  if v_after = v_before then raise exception 'Could not patch scalping exit daily-loss baseline'; end if;
  execute v_after;

  -- Older single-position scalping RPCs remain callable by the service role;
  -- keep their daily equity calculation consistent with the atomic batch RPC.
  v_oid := to_regprocedure('public.open_demo_scalping_paper_trade(uuid,uuid,text,text,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,timestamptz,timestamptz)');
  if v_oid is null then raise exception 'Missing legacy scalping entry function'; end if;
  v_before := pg_get_functiondef(v_oid);
  v_after := regexp_replace(
    v_before,
    'select\s+greatest\(0,\s*-coalesce\(sum\(least\(realized_pnl_delta_usd,\s*0\)\),\s*0\)\)\s+into\s+v_daily_loss\s+from\s+public\.demo_paper_realized_events\s+where\s+user_id\s*=\s*p_user_id\s+and\s+realized_at\s*>=\s*date_trunc\(''day'',\s*now\(\)\s+at\s+time\s+zone\s+''Africa/Nairobi''\)\s+at\s+time\s+zone\s+''Africa/Nairobi''\s*;',
    'v_daily_loss := greatest(0, round(public.get_demo_paper_day_start_balance(p_user_id) - public.get_demo_paper_account_balance(p_user_id), 2));',
    'gi'
  );
  if v_after = v_before then raise exception 'Could not patch DEMO net day-start drawdown'; end if;
  v_before := v_after;
  v_after := regexp_replace(v_before,
    'v_session\.starting_balance\s*\*\s*least\(v_preference\.max_daily_loss_pct,\s*1\.00\)\s*/\s*100',
    'public.get_demo_paper_day_start_balance(p_user_id) * least(v_preference.max_daily_loss_pct, 1.00) / 100','gi');
  v_after := regexp_replace(v_after,
    'v_session\.starting_balance\s*\*\s*0\.01',
    'public.get_demo_paper_day_start_balance(p_user_id) * 0.01','gi');
  if v_after = v_before then raise exception 'Could not patch legacy scalping entry baseline'; end if;
  execute v_after;

  v_oid := to_regprocedure('public.open_demo_scalping_paper_trade(uuid,uuid,text,text,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,numeric,timestamptz,timestamptz,timestamptz,text)');
  if v_oid is null then raise exception 'Missing idempotent scalping entry function'; end if;
  v_before := pg_get_functiondef(v_oid);
  v_after := regexp_replace(
    v_before,
    'select\s+greatest\(0,\s*-coalesce\(sum\(least\(realized_pnl_delta_usd,\s*0\)\),\s*0\)\)\s+into\s+v_daily_loss\s+from\s+public\.demo_paper_realized_events\s+where\s+user_id\s*=\s*p_user_id\s+and\s+realized_at\s*>=\s*date_trunc\(''day'',\s*now\(\)\s+at\s+time\s+zone\s+''Africa/Nairobi''\)\s+at\s+time\s+zone\s+''Africa/Nairobi''\s*;',
    'v_daily_loss := greatest(0, round(public.get_demo_paper_day_start_balance(p_user_id) - public.get_demo_paper_account_balance(p_user_id), 2));',
    'gi'
  );
  if v_after = v_before then raise exception 'Could not patch DEMO net day-start drawdown'; end if;
  v_before := v_after;
  v_after := regexp_replace(v_before,
    'v_session\.starting_balance\s*\*\s*least\(v_preference\.max_daily_loss_pct,\s*1\.00\)\s*/\s*100',
    'public.get_demo_paper_day_start_balance(p_user_id) * least(v_preference.max_daily_loss_pct, 1.00) / 100','gi');
  v_after := regexp_replace(v_after,
    'v_session\.starting_balance\s*\*\s*0\.01',
    'public.get_demo_paper_day_start_balance(p_user_id) * 0.01','gi');
  if v_after = v_before then raise exception 'Could not patch idempotent scalping entry baseline'; end if;
  execute v_after;

  -- All paper-ledger close paths use the same daily account baseline. Manual
  -- staged exits remain staged; this changes only the daily-loss comparison.
  v_oid := to_regprocedure('public.close_demo_paper_trade(uuid,uuid,numeric,numeric,text,timestamptz,text)');
  if v_oid is null then raise exception 'Missing DEMO full-close function'; end if;
  v_before := pg_get_functiondef(v_oid);
  v_after := regexp_replace(v_before,
    'starting_balance\s*\*\s*max_daily_loss_pct\s*/\s*100',
    'public.get_demo_paper_day_start_balance(p_user_id) * max_daily_loss_pct / 100','gi');
  if v_after = v_before then raise exception 'Could not patch DEMO full-close baseline'; end if;
  execute v_after;

  v_oid := to_regprocedure('public.manage_demo_paper_exit(uuid,uuid,text,numeric,numeric,text,timestamptz)');
  if v_oid is null then raise exception 'Missing BOT paper exit function'; end if;
  v_before := pg_get_functiondef(v_oid);
  v_after := regexp_replace(v_before,
    'starting_balance\s*\*\s*max_daily_loss_pct\s*/\s*100',
    'public.get_demo_paper_day_start_balance(p_user_id) * max_daily_loss_pct / 100','gi');
  if v_after = v_before then raise exception 'Could not patch BOT paper exit baseline'; end if;
  execute v_after;

  v_oid := to_regprocedure('public.manage_demo_manual_partial_exit(uuid,uuid,text,numeric,numeric,text,timestamptz)');
  if v_oid is null then raise exception 'Missing manual partial-exit function'; end if;
  v_before := pg_get_functiondef(v_oid);
  v_after := regexp_replace(v_before,
    'starting_balance\s*\*\s*max_daily_loss_pct\s*/\s*100',
    'public.get_demo_paper_day_start_balance(p_user_id) * max_daily_loss_pct / 100','gi');
  if v_after = v_before then raise exception 'Could not patch manual partial-exit baseline'; end if;
  execute v_after;

end;
$migration$;

commit;
