-- The legacy demo worker lease table is service-role-only.
-- Enable RLS as defense in depth while preserving trusted server access.
alter table public.traderwin_worker_leases enable row level security;
revoke all on public.traderwin_worker_leases from public, anon, authenticated;
grant all on public.traderwin_worker_leases to service_role;

comment on table public.traderwin_worker_leases is
  'Server-only lease state for the legacy DEMO worker. RLS is enabled and browser roles have no privileges; service_role bypasses RLS for trusted worker operations.';
