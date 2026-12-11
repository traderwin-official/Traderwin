-- Prevent queued DEMO controls from surviving a terminal revocation or re-pair.
-- Re-pairing must never replay stale START_BOT/STOP_BOT intent from an old token.

create or replace function public.mt5_cancel_stale_commands_on_binding_transition()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.connection_status in ('REVOKED','PENDING')
     and old.connection_status is distinct from new.connection_status then
    update public.mt5_execution_commands
       set state = 'CANCELLED'
     where account_ref = new.account_ref
       and state in ('QUEUED','DELIVERED');
  end if;
  return new;
end;
$$;

drop trigger if exists mt5_cancel_stale_commands_on_binding_transition
  on public.mt5_terminal_bindings;

create trigger mt5_cancel_stale_commands_on_binding_transition
after update of connection_status on public.mt5_terminal_bindings
for each row
execute function public.mt5_cancel_stale_commands_on_binding_transition();

revoke all on function public.mt5_cancel_stale_commands_on_binding_transition() from public, anon, authenticated;

comment on function public.mt5_cancel_stale_commands_on_binding_transition() is
  'Cancels queued/delivered DEMO controls when a terminal is revoked or reset to pending, preventing stale controls from replaying after re-pair.';
