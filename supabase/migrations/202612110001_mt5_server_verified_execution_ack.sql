-- Allow the server to persist APPLIED only after it independently verifies
-- a terminal claim against a fresh, authenticated DEMO broker snapshot.
-- This does NOT change mt5_claim_execution_commands: delivery remains STOP_BOT
-- only until the version-2 terminal executor and its acceptance suite are ready.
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
  if v_command.state = 'APPLIED' and p_outcome <> 'APPLIED' then
    raise exception 'applied command cannot move backwards' using errcode = '55000';
  end if;
  if v_command.state = 'REJECTED' and p_outcome <> 'REJECTED' then
    raise exception 'rejected command state cannot be rewritten' using errcode = '55000';
  end if;
  if v_command.state = 'UNKNOWN' and p_outcome <> 'UNKNOWN' then
    raise exception 'unknown command state cannot be rewritten' using errcode = '55000';
  end if;

  if p_outcome = 'APPLIED' then
    if v_command.command_type = 'STOP_BOT' then
      v_applied_evidence_valid :=
        v_evidence->>'terminalStatus' = 'CONFIRMED'
        and v_evidence->>'botState' = 'STOPPED'
        and v_evidence->>'pendingOrdersCancelled' = 'true';
    elsif v_command.command_type in (
      'PLACE_MARKET_ORDER','CLOSE_POSITION','MODIFY_PROTECTION'
    ) then
      -- brokerEvidenceVerified is injected only by the bridge after its
      -- independent verifier matches the immutable command payload to fresh
      -- broker positions/deals. Terminals cannot call this service-role RPC.
      v_applied_evidence_valid :=
        v_evidence->>'terminalStatus' = 'CONFIRMED'
        and v_evidence->>'brokerConfirmed' = 'true'
        and v_evidence->>'brokerEvidenceVerified' = 'true';
    end if;
    if v_applied_evidence_valid is not true then
      raise exception 'APPLIED requires server-verified command-specific broker evidence'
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
  'DEMO-only acknowledgement. Order mutations may be APPLIED only when the server marks fresh broker evidence verified; queue delivery remains STOP_BOT only until the terminal executor release.';


-- Separate v2 outbox claim. The existing v1 function remains STOP_BOT-only.
-- This RPC is reachable only through the bridge's separately disabled v2 flag
-- and requires a fresh, authenticated DEMO terminal heartbeat.
create or replace function public.mt5_claim_broker_execution_commands(
  p_account_ref text,
  p_limit integer default 5
)
returns setof public.mt5_execution_commands
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_limit integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_account_ref is null or p_account_ref !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or p_limit is null or p_limit < 1 or p_limit > 10 then
    raise exception 'invalid DEMO execution claim scope' using errcode = '22023';
  end if;
  v_limit := p_limit;

  update public.mt5_execution_commands
     set state = 'EXPIRED'
   where account_ref = p_account_ref
     and account_mode = 'DEMO'
     and state in ('QUEUED','DELIVERED')
     and expires_at <= v_now;

  with eligible as (
    select c.id
      from public.mt5_execution_commands c
      join public.mt5_terminal_bindings b
        on b.account_ref = c.account_ref
       and b.user_id = c.user_id
       and b.account_mode = c.account_mode
     where c.account_ref = p_account_ref
       and c.account_mode = 'DEMO'
       and b.account_mode = 'DEMO'
       and b.connection_status = 'CONNECTED'
       and b.last_heartbeat_at >= v_now - interval '5 seconds'
       and b.last_heartbeat_at <= v_now
       and c.command_type in ('PLACE_MARKET_ORDER','CLOSE_POSITION','MODIFY_PROTECTION')
       and c.state = 'QUEUED'
       and c.expires_at > v_now
       and c.delivery_attempts < 20
     order by c.created_at, c.id
     for update of c skip locked
     limit v_limit
  )
  update public.mt5_execution_commands c
     set state = 'DELIVERED',
         delivered_at = coalesce(c.delivered_at, v_now),
         delivery_attempts = c.delivery_attempts + 1
    from eligible e
   where c.id = e.id;

  -- Redeliver the same durable command identity after a lost response.
  -- The terminal journal must deduplicate; a timeout never creates a new order.
  return query
  select c.*
    from public.mt5_execution_commands c
    join public.mt5_terminal_bindings b
      on b.account_ref = c.account_ref
     and b.user_id = c.user_id
     and b.account_mode = c.account_mode
   where c.account_ref = p_account_ref
     and c.account_mode = 'DEMO'
     and b.account_mode = 'DEMO'
     and b.connection_status = 'CONNECTED'
     and b.last_heartbeat_at >= v_now - interval '5 seconds'
     and b.last_heartbeat_at <= v_now
     and c.command_type in ('PLACE_MARKET_ORDER','CLOSE_POSITION','MODIFY_PROTECTION')
     and c.state = 'DELIVERED'
     and c.expires_at > v_now
     and c.delivery_attempts <= 20
   order by c.created_at, c.id
   limit v_limit;
end;
$$;

revoke all on function public.mt5_claim_broker_execution_commands(text, integer)
  from public, anon, authenticated;
grant execute on function public.mt5_claim_broker_execution_commands(text, integer)
  to service_role;

comment on function public.mt5_claim_broker_execution_commands(text, integer) is
  'Version-2 MT5 broker command outbox. DEMO-only and fresh-heartbeat fenced. Bridge flag and v2 terminal handshake remain disabled until paired terminal executor acceptance.';
