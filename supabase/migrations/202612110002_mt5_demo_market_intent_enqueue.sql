-- Server-only, idempotent insertion of a risk-admitted MT5 DEMO market intent.
-- The strategy/risk gate runs in the bridge service; this RPC independently
-- fences ownership, account mode, terminal freshness, payload shape and expiry.
create or replace function public.mt5_enqueue_broker_market_order(
  p_account_ref text,
  p_user_id uuid,
  p_idempotency_key text,
  p_payload jsonb,
  p_expires_at timestamptz
)
returns public.mt5_execution_commands
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_command public.mt5_execution_commands;
  v_binding public.mt5_terminal_bindings;
  v_entry numeric;
  v_stop numeric;
  v_target numeric;
  v_volume numeric;
  v_magic numeric;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
  if p_account_ref is null or p_account_ref !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or p_user_id is null
     or p_idempotency_key is null
     or p_idempotency_key !~ '^[A-Za-z0-9._:-]{16,128}$'
     or octet_length(p_payload::text) > 8192
     or p_expires_at is null
     or p_expires_at <= v_now
     or p_expires_at > v_now + interval '60 seconds' then
    raise exception 'invalid MT5 DEMO market command envelope' using errcode = '22023';
  end if;

  if (select count(*) from jsonb_object_keys(p_payload)) <> 7
     or not (p_payload ?& array['symbol','side','volume','expectedPrice','stopLoss','takeProfit','magicNumber'])
     or jsonb_typeof(p_payload->'symbol') <> 'string'
     or p_payload->>'symbol' !~ '^[A-Za-z0-9._-]{1,32}$'
     or p_payload->>'side' not in ('BUY','SELL')
     or jsonb_typeof(p_payload->'volume') <> 'number'
     or jsonb_typeof(p_payload->'expectedPrice') <> 'number'
     or jsonb_typeof(p_payload->'stopLoss') <> 'number'
     or jsonb_typeof(p_payload->'takeProfit') <> 'number'
     or jsonb_typeof(p_payload->'magicNumber') <> 'number' then
    raise exception 'invalid MT5 market order payload shape' using errcode = '22023';
  end if;

  v_volume := (p_payload->>'volume')::numeric;
  v_entry := (p_payload->>'expectedPrice')::numeric;
  v_stop := (p_payload->>'stopLoss')::numeric;
  v_target := (p_payload->>'takeProfit')::numeric;
  v_magic := (p_payload->>'magicNumber')::numeric;
  if v_volume <= 0 or v_entry <= 0 or v_stop <= 0 or v_target <= 0
     or v_magic <= 0 or v_magic <> trunc(v_magic)
     or (p_payload->>'side' = 'BUY' and not (v_stop < v_entry and v_entry < v_target))
     or (p_payload->>'side' = 'SELL' and not (v_target < v_entry and v_entry < v_stop)) then
    raise exception 'invalid MT5 market order levels or values' using errcode = '22023';
  end if;

  select * into v_binding
    from public.mt5_terminal_bindings
   where account_ref = p_account_ref
     and user_id = p_user_id
     and account_mode = 'DEMO'
     and connection_status = 'CONNECTED'
     and last_heartbeat_at >= v_now - interval '5 seconds'
     and last_heartbeat_at <= v_now
   for share;
  if not found then
    raise exception 'fresh connected DEMO terminal binding required' using errcode = '42501';
  end if;

  insert into public.mt5_execution_commands(
    account_ref, user_id, account_mode, command_type,
    idempotency_key, payload, state, expires_at
  ) values (
    p_account_ref, p_user_id, 'DEMO', 'PLACE_MARKET_ORDER',
    p_idempotency_key, p_payload, 'QUEUED', p_expires_at
  ) on conflict (account_ref, idempotency_key) do nothing
  returning * into v_command;

  if not found then
    select * into v_command
      from public.mt5_execution_commands
     where account_ref = p_account_ref
       and idempotency_key = p_idempotency_key
     for share;
    if not found or v_command.user_id <> p_user_id
       or v_command.account_mode <> 'DEMO'
       or v_command.command_type <> 'PLACE_MARKET_ORDER'
       or v_command.payload is distinct from p_payload then
      raise exception 'MT5 idempotency key reused with different intent' using errcode = '23505';
    end if;
  end if;
  return v_command;
end;
$$;

revoke all on function public.mt5_enqueue_broker_market_order(text, uuid, text, jsonb, timestamptz)
  from public, anon, authenticated;
grant execute on function public.mt5_enqueue_broker_market_order(text, uuid, text, jsonb, timestamptz)
  to service_role;

comment on function public.mt5_enqueue_broker_market_order(text, uuid, text, jsonb, timestamptz) is
  'Service-role-only idempotent enqueue for server-admitted MT5 DEMO market intents. Requires exact paired user, fresh connected DEMO heartbeat, strict order payload and short expiry.';

     or p_payload is null
     or jsonb_typeof(p_payload) <> 'object'
     or octet_length(p_payload::text) > 8192
     or p_expires_at is null
     or p_expires_at <= v_now
     or p_expires_at > v_now + interval '60 seconds' then
    raise exception 'invalid MT5 DEMO market command envelope' using errcode = '22023';
  end if;

  if (select count(*) from jsonb_object_keys(p_payload)) <> 7
     or not (p_payload ?& array['symbol','side','volume','expectedPrice','stopLoss','takeProfit','magicNumber'])
     or jsonb_typeof(p_payload->'symbol') <> 'string'
     or p_payload->>'symbol' !~ '^[A-Za-z0-9._-]{1,32}$'
     or p_payload->>'side' not in ('BUY','SELL')
     or jsonb_typeof(p_payload->'volume') <> 'number'
     or jsonb_typeof(p_payload->'expectedPrice') <> 'number'
     or jsonb_typeof(p_payload->'stopLoss') <> 'number'
     or jsonb_typeof(p_payload->'takeProfit') <> 'number'
     or jsonb_typeof(p_payload->'magicNumber') <> 'number' then
    raise exception 'invalid MT5 market order payload shape' using errcode = '22023';
  end if;

  v_volume := (p_payload->>'volume')::numeric;
  v_entry := (p_payload->>'expectedPrice')::numeric;
  v_stop := (p_payload->>'stopLoss')::numeric;
  v_target := (p_payload->>'takeProfit')::numeric;
  v_magic := (p_payload->>'magicNumber')::numeric;
  if v_volume <= 0 or v_entry <= 0 or v_stop <= 0 or v_target <= 0
     or v_magic <= 0 or v_magic <> trunc(v_magic)
     or (p_payload->>'side' = 'BUY' and not (v_stop < v_entry and v_entry < v_target))
     or (p_payload->>'side' = 'SELL' and not (v_target < v_entry and v_entry < v_stop)) then
    raise exception 'invalid MT5 market order levels or values' using errcode = '22023';
  end if;

  select * into v_binding
    from public.mt5_terminal_bindings
   where account_ref = p_account_ref
     and user_id = p_user_id
     and account_mode = 'DEMO'
     and connection_status = 'CONNECTED'
     and last_heartbeat_at >= v_now - interval '5 seconds'
     and last_heartbeat_at <= v_now
   for share;
  if not found then
    raise exception 'fresh connected DEMO terminal binding required' using errcode = '42501';
  end if;

  insert into public.mt5_execution_commands(
    account_ref, user_id, account_mode, command_type,
    idempotency_key, payload, state, expires_at
  ) values (
    p_account_ref, p_user_id, 'DEMO', 'PLACE_MARKET_ORDER',
    p_idempotency_key, p_payload, 'QUEUED', p_expires_at
  ) on conflict (account_ref, idempotency_key) do nothing
  returning * into v_command;

  if not found then
    select * into v_command
      from public.mt5_execution_commands
     where account_ref = p_account_ref
       and idempotency_key = p_idempotency_key
     for share;
    if not found or v_command.user_id <> p_user_id
       or v_command.account_mode <> 'DEMO'
       or v_command.command_type <> 'PLACE_MARKET_ORDER'
       or v_command.payload is distinct from p_payload then
      raise exception 'MT5 idempotency key reused with different intent' using errcode = '23505';
    end if;
  end if;
  return v_command;
end;
$$;

revoke all on function public.mt5_enqueue_broker_market_order(text, uuid, text, jsonb, timestamptz)
  from public, anon, authenticated;
grant execute on function public.mt5_enqueue_broker_market_order(text, uuid, text, jsonb, timestamptz)
  to service_role;

comment on function public.mt5_enqueue_broker_market_order(text, uuid, text, jsonb, timestamptz) is
  'Service-role-only idempotent enqueue for server-admitted MT5 DEMO market intents. Requires exact paired user, fresh connected DEMO heartbeat, strict order payload and short expiry.';
