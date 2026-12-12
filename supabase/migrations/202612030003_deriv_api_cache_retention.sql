-- Deriv API terms permit caching API-derived content for no more than 24 hours.
-- Keep the worker's quote/signal cache inside that retention window and delete expired rows.
alter table public.scalping_market_ticks
  add column if not exists expires_at timestamptz;
update public.scalping_market_ticks
   set expires_at=coalesce(received_at,quote_as_of,updated_at,now()) + interval '24 hours'
 where expires_at is null;
alter table public.scalping_market_ticks
  alter column expires_at set default (now() + interval '24 hours'),
  alter column expires_at set not null;

alter table public.scalping_signal_events
  add column if not exists expires_at timestamptz;
update public.scalping_signal_events
   set expires_at=coalesce(created_at,signal_as_of,now()) + interval '24 hours'
 where expires_at is null;
alter table public.scalping_signal_events
  alter column expires_at set default (now() + interval '24 hours'),
  alter column expires_at set not null;

create index if not exists scalping_market_ticks_expires_at_idx
  on public.scalping_market_ticks(expires_at);
create index if not exists scalping_signal_events_expires_at_idx
  on public.scalping_signal_events(expires_at);

create or replace function public.prune_expired_deriv_api_cache()
returns integer
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_ticks integer := 0;
  v_signals integer := 0;
begin
  -- EXECUTE is revoked from browser roles; SECURITY DEFINER lets the owner-run
  -- pg_cron job and trusted service role perform the same bounded cleanup.
  delete from public.scalping_market_ticks where expires_at <= clock_timestamp();
  get diagnostics v_ticks = row_count;
  delete from public.scalping_signal_events where expires_at <= clock_timestamp();
  get diagnostics v_signals = row_count;
  return v_ticks + v_signals;
end;
$$;
revoke all on function public.prune_expired_deriv_api_cache() from public,anon,authenticated;
grant execute on function public.prune_expired_deriv_api_cache() to service_role;
comment on function public.prune_expired_deriv_api_cache() is
  'Deletes expired Deriv API quote and signal cache rows. Cache expiry is capped at 24 hours. Service role only.';

-- Supabase production has pg_cron enabled. Keep this migration portable to CI
-- and self-hosted installs where pg_cron is not installed.
do $$
begin
  if exists (select 1 from pg_extension where extname='pg_cron') then
    if not exists (select 1 from cron.job where jobname='young-tiger-deriv-api-cache-expiry') then
      perform cron.schedule(
        'young-tiger-deriv-api-cache-expiry',
        '*/15 * * * *',
        'select public.prune_expired_deriv_api_cache()'
      );
    end if;
  end if;
end;
$$;
