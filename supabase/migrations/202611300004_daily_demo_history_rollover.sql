-- Daily DEMO history rollover in Kenya local time.
-- This expires only unfilled DEMO pending-entry plans from earlier Nairobi days.
-- Executed paper trades, account balances, open positions and audit records remain intact.

create or replace function public.expire_previous_day_demo_manual_entry_batches()
returns integer
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_day_start timestamptz;
  v_expired integer := 0;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Service role required';
  end if;

  v_day_start := date_trunc('day', now() at time zone 'Africa/Nairobi')
    at time zone 'Africa/Nairobi';

  update public.demo_manual_entry_batches
     set status='EXPIRED',
         terminal_reason='DAILY_RESET',
         updated_at=now()
   where status='PENDING'
     and created_at < v_day_start;

  get diagnostics v_expired = row_count;
  return v_expired;
end;
$$;

revoke all on function public.expire_previous_day_demo_manual_entry_batches() from public,anon,authenticated;
grant execute on function public.expire_previous_day_demo_manual_entry_batches() to service_role;
