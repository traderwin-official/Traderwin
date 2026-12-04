-- Harden MT5 terminal acknowledgement idempotency and expiry.
-- A terminal event ID is bound to one exact command/outcome/evidence tuple.
-- Late acknowledgements cannot make an expired control command look accepted.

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
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;

  if p_account_ref is null or p_command_id is null
     or p_event_id is null or length(p_event_id) not between 16 and 128
     or p_outcome is null or p_outcome not in ('RECEIVED','REJECTED','UNKNOWN')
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

  -- A repeated event is harmless only when every identity-bearing field
  -- exactly matches the original event. Reusing an ID for another command
  -- or a different outcome/evidence is a hard conflict.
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

  if v_command.state not in ('DELIVERED','ACKNOWLEDGED','REJECTED','UNKNOWN') then
    raise exception 'command is not in an acknowledgeable state' using errcode = '55000';
  end if;

  v_state := case p_outcome
    when 'RECEIVED' then 'ACKNOWLEDGED'
    when 'REJECTED' then 'REJECTED'
    else 'UNKNOWN'
  end;

  if v_command.state in ('REJECTED','UNKNOWN') and v_command.state <> v_state then
    raise exception 'terminal command state cannot be rewritten' using errcode = '55000';
  end if;

  update public.mt5_execution_commands
     set state = v_state,
         acknowledged_at = coalesce(acknowledged_at, v_now),
         terminal_event_id = p_event_id,
         terminal_result = v_evidence,
         error_code = case when p_outcome = 'REJECTED' then nullif(v_evidence->>'errorCode','') else error_code end
   where id = p_command_id
   returning * into v_command;

  return v_command;
end;
$$;

revoke all on function public.mt5_ack_execution_command(text, uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.mt5_ack_execution_command(text, uuid, text, text, jsonb) to service_role;

comment on function public.mt5_ack_execution_command(text, uuid, text, text, jsonb) is
  'DEMO-only acknowledgement. Replayed event IDs must match the original command, outcome and evidence exactly; expired commands cannot be newly acknowledged.';
