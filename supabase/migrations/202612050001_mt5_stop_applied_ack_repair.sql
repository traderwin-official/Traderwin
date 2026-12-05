-- Repair the first-release STOP_BOT APPLIED acknowledgement contract.
-- The EA's broker-confirmed STOP already writes APPLIED evidence, but the
-- original queue migration omitted APPLIED from both the state/event checks
-- and the acknowledgement RPC. Keep order execution commands unclaimable.

alter table public.mt5_execution_commands
  drop constraint if exists mt5_execution_commands_state_check;
alter table public.mt5_execution_commands
  add constraint mt5_execution_commands_state_check
  check (state in (
    'QUEUED','DELIVERED','ACKNOWLEDGED','APPLIED','REJECTED','UNKNOWN','EXPIRED','CANCELLED'
  ));

alter table public.mt5_execution_command_events
  drop constraint if exists mt5_execution_command_events_event_type_check;
alter table public.mt5_execution_command_events
  add constraint mt5_execution_command_events_event_type_check
  check (event_type in ('RECEIVED','APPLIED','REJECTED','UNKNOWN'));

create or replace function public.mt5_ack_execution_command(
  p_account_ref text,
  p_command_id uuid,
  p_event_id text,
  p_outcome text,
  p_evidence jsonb default '{}'::jsonb
)
returns public.mt5_execution_commands
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_command public.mt5_execution_commands;
  v_state text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;

  if p_account_ref is null or p_command_id is null
     or p_event_id is null or length(p_event_id) not between 16 and 128
     or p_outcome is null or p_outcome not in ('RECEIVED','APPLIED','REJECTED','UNKNOWN')
     or jsonb_typeof(coalesce(p_evidence, '{}'::jsonb)) <> 'object'
     or octet_length(coalesce(p_evidence, '{}'::jsonb)::text) > 8192 then
    raise exception 'invalid terminal acknowledgement' using errcode = '22023';
  end if;

  select * into v_command
    from public.mt5_execution_commands
   where id = p_command_id and account_ref = p_account_ref
     and account_mode = 'DEMO'
   for update;
  if not found then
    raise exception 'command not found for this DEMO account' using errcode = 'P0002';
  end if;

  -- This migration only approves STOP_BOT's terminal-side completion.
  -- Market orders, closes and protection changes still cannot be APPLIED.
  if p_outcome = 'APPLIED' and (
       v_command.command_type <> 'STOP_BOT'
       or p_evidence->>'terminalStatus' is distinct from 'CONFIRMED'
       or p_evidence->>'botState' is distinct from 'STOPPED'
       or p_evidence->'pendingOrdersCancelled' is distinct from 'true'::jsonb
     ) then
    raise exception 'command-specific broker evidence required' using errcode = '22023';
  end if;

  insert into public.mt5_execution_command_events(
    command_id, account_ref, event_id, event_type, evidence
  ) values (
    p_command_id, p_account_ref, p_event_id, p_outcome, coalesce(p_evidence, '{}'::jsonb)
  ) on conflict (account_ref, event_id) do nothing;

  if not found then
    return v_command;
  end if;

  if v_command.state not in ('DELIVERED','ACKNOWLEDGED','APPLIED','REJECTED','UNKNOWN') then
    raise exception 'command is not in an acknowledgeable state' using errcode = '55000';
  end if;

  v_state := case p_outcome
    when 'RECEIVED' then 'ACKNOWLEDGED'
    when 'APPLIED' then 'APPLIED'
    when 'REJECTED' then 'REJECTED'
    else 'UNKNOWN'
  end;

  if v_command.state in ('APPLIED','REJECTED','UNKNOWN') then
    raise exception 'terminal command state cannot be rewritten' using errcode = '55000';
  end if;

  update public.mt5_execution_commands
     set state = v_state,
         acknowledged_at = coalesce(acknowledged_at, clock_timestamp()),
         terminal_event_id = p_event_id,
         terminal_result = coalesce(p_evidence, '{}'::jsonb),
         error_code = case when p_outcome = 'REJECTED'
           then nullif(p_evidence->>'errorCode','') else error_code end
   where id = p_command_id
   returning * into v_command;

  return v_command;
end;
$$;

revoke all on function public.mt5_ack_execution_command(text, uuid, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.mt5_ack_execution_command(text, uuid, text, text, jsonb)
  to service_role;

comment on function public.mt5_ack_execution_command(text, uuid, text, text, jsonb) is
  'DEMO-only acknowledgement RPC. APPLIED is permitted only for broker-confirmed STOP_BOT; all order/position execution commands remain disabled.';
