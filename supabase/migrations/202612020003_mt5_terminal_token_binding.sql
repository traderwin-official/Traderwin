-- Per-terminal bearer token hashes for secure user-to-MT5-terminal pairing.
-- Raw terminal tokens are returned once by the authenticated pairing API and
-- are never stored in Supabase. The bridge compares SHA-256 hashes server-side.

alter table public.mt5_terminal_bindings
  add column if not exists terminal_token_hash text,
  add column if not exists terminal_token_created_at timestamptz,
  add column if not exists terminal_token_last_used_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'mt5_terminal_bindings_token_hash_format'
       and conrelid = 'public.mt5_terminal_bindings'::regclass
  ) then
    alter table public.mt5_terminal_bindings
      add constraint mt5_terminal_bindings_token_hash_format
      check (terminal_token_hash is null or terminal_token_hash ~ '^[0-9a-f]{64}$');
  end if;
end;
$$;

create unique index if not exists mt5_terminal_bindings_token_hash_uidx
  on public.mt5_terminal_bindings(terminal_token_hash)
  where terminal_token_hash is not null;

revoke all on public.mt5_terminal_bindings from public, anon, authenticated;
grant all on public.mt5_terminal_bindings to service_role;

comment on column public.mt5_terminal_bindings.terminal_token_hash is
  'SHA-256 hash of the terminal bearer token. The raw token is shown once to the authenticated owner and never persisted.';
comment on column public.mt5_terminal_bindings.terminal_token_created_at is
  'Timestamp when the current terminal bearer token was issued.';
comment on column public.mt5_terminal_bindings.terminal_token_last_used_at is
  'Server-side timestamp of the most recent successful terminal authentication.';
