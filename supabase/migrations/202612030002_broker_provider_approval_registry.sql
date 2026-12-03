-- Server-only broker/API approval registry. Provider discovery is never approval.
-- Every broker/API product/jurisdiction/capability tuple is reviewed independently.
create table if not exists public.broker_provider_approvals (
  id uuid primary key default gen_random_uuid(),
  provider_id text not null check (provider_id ~ '^[a-z0-9][a-z0-9._-]{1,79}$'),
  api_product text not null check (length(trim(api_product)) between 2 and 120),
  integration_method text not null check (integration_method in ('OFFICIAL_API','OFFICIAL_WEBSOCKET','OFFICIAL_SDK','MT5_EA','FIX')),
  approval_status text not null default 'REVIEW_REQUIRED'
    check (approval_status in ('DENIED','REVIEW_REQUIRED','DEMO_ONLY','APPROVED')),
  jurisdiction text not null check (jurisdiction ~ '^[A-Z]{2}(-[A-Z0-9]{1,8})?$'),
  terms_url text not null check (terms_url ~ '^https://'),
  api_docs_url text not null check (api_docs_url ~ '^https://'),
  evidence_sha256 text,
  reviewed_at timestamptz,
  expires_at timestamptz,
  automated_trading_allowed boolean not null default false,
  third_party_automation_allowed boolean not null default false,
  real_execution_allowed boolean not null default false,
  account_modes text[] not null default '{}',
  capabilities text[] not null default '{}',
  instruments text[] not null default '{}',
  order_types text[] not null default '{}',
  approved_scopes text[] not null default '{}',
  rate_limit_per_minute integer check (rate_limit_per_minute is null or rate_limit_per_minute > 0),
  adapter_version text,
  review_reason text,
  reviewed_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(provider_id,api_product,jurisdiction),
  check (account_modes <@ array['DEMO','REAL']::text[]),
  check (
    approval_status not in ('DEMO_ONLY','APPROVED')
    or (
      reviewed_at is not null and expires_at is not null and expires_at > reviewed_at
      and evidence_sha256 is not null and evidence_sha256 ~ '^[0-9a-f]{64}$'
      and reviewed_by is not null
      and automated_trading_allowed = true
      and third_party_automation_allowed = true
      and 'DEMO' = any(account_modes)
    )
  ),
  check (approval_status <> 'DEMO_ONLY' or (real_execution_allowed = false and account_modes = array['DEMO']::text[])),
  check (real_execution_allowed = false or
    (approval_status = 'APPROVED' and 'REAL' = any(account_modes)))
);
comment on table public.broker_provider_approvals is
  'Server-only provider permission registry. Missing, expired or ambiguous approval is denied. Records are scoped to provider API product and jurisdiction.';
comment on column public.broker_provider_approvals.evidence_sha256 is
  'SHA-256 of the reviewed official terms/API permission evidence snapshot; never a credential hash.';

create table if not exists public.broker_provider_approval_audit (
  id bigint generated always as identity primary key,
  approval_id uuid,
  provider_id text not null,
  api_product text not null,
  jurisdiction text not null,
  operation text not null check (operation in ('INSERT','UPDATE','DELETE')),
  old_record jsonb,
  new_record jsonb,
  actor_user_id uuid,
  actor_role text,
  occurred_at timestamptz not null default now()
);
comment on table public.broker_provider_approval_audit is
  'Append-only audit trail for broker provider permission and capability approval changes.';

create or replace function public.audit_broker_provider_approval()
returns trigger
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_id uuid;
  v_provider text;
  v_product text;
  v_jurisdiction text;
  v_actor uuid;
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op='INSERT' then
    v_id:=new.id; v_provider:=new.provider_id; v_product:=new.api_product;
    v_jurisdiction:=new.jurisdiction;
    v_actor:=coalesce(auth.uid(),new.updated_by,new.reviewed_by);
    v_new:=to_jsonb(new);
  elsif tg_op='UPDATE' then
    v_id:=new.id; v_provider:=new.provider_id; v_product:=new.api_product;
    v_jurisdiction:=new.jurisdiction;
    v_actor:=coalesce(auth.uid(),new.updated_by,old.updated_by,new.reviewed_by,old.reviewed_by);
    v_old:=to_jsonb(old); v_new:=to_jsonb(new);
  else
    v_id:=old.id; v_provider:=old.provider_id; v_product:=old.api_product;
    v_jurisdiction:=old.jurisdiction;
    v_actor:=coalesce(auth.uid(),old.updated_by,old.reviewed_by);
    v_old:=to_jsonb(old);
  end if;
  insert into public.broker_provider_approval_audit
    (approval_id,provider_id,api_product,jurisdiction,operation,old_record,new_record,actor_user_id,actor_role)
  values (v_id,v_provider,v_product,v_jurisdiction,tg_op,v_old,v_new,v_actor,coalesce(auth.role(),'unknown'));
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;

drop trigger if exists broker_provider_approval_audit_trigger on public.broker_provider_approvals;
create trigger broker_provider_approval_audit_trigger
  after insert or update or delete on public.broker_provider_approvals
  for each row execute function public.audit_broker_provider_approval();

alter table public.broker_provider_approvals enable row level security;
alter table public.broker_provider_approval_audit enable row level security;
revoke all on public.broker_provider_approvals,public.broker_provider_approval_audit
  from public,anon,authenticated;
grant select,insert,update,delete on public.broker_provider_approvals to service_role;
grant select,insert on public.broker_provider_approval_audit to service_role;
grant usage,select on sequence public.broker_provider_approval_audit_id_seq to service_role;
revoke all on function public.audit_broker_provider_approval() from public,anon,authenticated;
grant execute on function public.audit_broker_provider_approval() to service_role;
