-- Tighten the existing STOP_BOT APPLIED acknowledgement contract.
-- The EA must confirm STOPPED and independently verify that every bot-owned
-- pending order is gone. This does not enable order-entry/close/modify claims.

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
  v_existing_event public.mt5_execution_command_events;
  v_state text;
  v_evidence jsonb := coalesce(p_evidence, '{}'::jsonb);
  v_now timestamptz := clock_timestamp();
  v_applied_evidence_valid boolean := false;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;

  if p_account_ref is null or p_command_id is null
     or p_event_id is null or length(p_event_id) not between 16 and 128
     or p_outcome is null or p_outcome not in ('RECEIVED','APPLIED','REJECTED','UNKNOWN')
     or jsonb_typeof(v_evidence) <> 'object'
     or octet_length(v_evidence::text) > 8192 then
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

  insert into public.mt5_execution_command_events(
    command_id, account_ref, event_id, event_type, evidence
  ) values (
    p_command_id, p_account_ref, p_event_id, p_outcome, v_evidence
  ) on conflict (account_ref, event_id) do nothing;

  if not found then
    select * into v_existing_event
      from public.mt5_execution_command_events
     where account_ref = p_account_ref and event_id = p_event_id;
    if not found
       or v_existing_event.command_id <> p_command_id
       or v_existing_event.event_type <> p_outcome
       or v_existing_event.evidence is distinct from v_evidence then
      raise exception 'terminal event ID was reused with different command evidence'
        using errcode = '23505';
    end if;
    return v_command;
  end if;

  if v_command.expires_at <= v_now then
    raise exception 'terminal command has expired' using errcode = '55000';
  end if;

  if v_command.state not in ('DELIVERED','ACKNOWLEDGED','APPLIED','REJECTED','UNKNOWN') then
    raise exception 'command is not in an acknowledgeable state' using errcode = '55000';
  end if;

  -- A new event cannot rewrite any terminal state. Exact replay returned above.
  if v_command.state in ('APPLIED','REJECTED','UNKNOWN') then
    raise exception 'terminal command state cannot be rewritten' using errcode = '55000';
  end if;

  if p_outcome = 'APPLIED' then
    if v_command.command_type = 'STOP_BOT' then
      v_applied_evidence_valid :=
        v_evidence->>'terminalStatus' = 'CONFIRMED'
        and v_evidence->>'botState' = 'STOPPED'
        and v_evidence->'pendingOrdersCancelled' is not distinct from 'true'::jsonb;
    end if;
    if v_applied_evidence_valid is not true then
      raise exception 'APPLIED requires command-specific broker-confirmed evidence'
        using errcode = '22023';
    end if;
  end if;

  v_state := case p_outcome
    when 'RECEIVED' then 'ACKNOWLEDGED'
    when 'APPLIED' then 'APPLIED'
    when 'REJECTED' then 'REJECTED'
    else 'UNKNOWN'
  end;

  update public.mt5_execution_commands
     set state = v_state,
         acknowledged_at = coalesce(acknowledged_at, v_now),
         terminal_event_id = p_event_id,
         terminal_result = v_evidence,
         error_code = case when p_outcome = 'REJECTED'
           then nullif(v_evidence->>'errorCode','') else error_code end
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
  'DEMO-only acknowledgement. Exact event replay is idempotent; only STOP_BOT may be APPLIED with confirmed STOPPED state and proof that bot pending orders are cancelled. Order/position mutations remain disabled.';
