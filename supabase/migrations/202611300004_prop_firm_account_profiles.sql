-- Server-reviewed, account-scoped prop-firm rule profiles for Young Tiger FX.
-- Members can read their own profile status but cannot write or self-verify rules.
begin;

create table if not exists public.prop_firm_account_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  broker_code text not null check (broker_code ~ '^[A-Z][A-Z0-9_]{1,31}$'),
  broker_account_ref text not null check (char_length(broker_account_ref) between 1 and 120),
  account_mode text not null check (account_mode in ('DEMO','REAL')),
  firm_name text not null check (char_length(firm_name) between 2 and 80),
  program_name text not null check (char_length(program_name) between 1 and 120),
  account_stage text not null default 'EVALUATION'
    check (account_stage in ('EVALUATION','VERIFICATION','FUNDED','OTHER')),
  policy_rules jsonb not null check (jsonb_typeof(policy_rules) = 'object'),
  rules_source_url text not null check (
    rules_source_url ~ '^https://[^[:space:]]+$' and char_length(rules_source_url) <= 2048
  ),
  rules_terms_version text not null check (char_length(rules_terms_version) between 1 and 120),
  status text not null default 'PENDING'
    check (status in ('PENDING','VERIFIED','REJECTED','SUSPENDED')),
  rules_source_reviewed boolean not null default false,
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null,
  review_note text check (review_note is null or char_length(review_note) <= 500),
  unique (user_id, broker_code, broker_account_ref, account_mode, firm_name, program_name, account_stage),
  check (
    (status = 'PENDING' and reviewed_at is null and reviewed_by is null)
    or (status <> 'PENDING' and reviewed_at is not null and reviewed_by is not null)
  )
);

alter table public.prop_firm_account_profiles
  add column if not exists rules_source_reviewed boolean not null default false;

create index if not exists prop_firm_profiles_user_status_idx
  on public.prop_firm_account_profiles(user_id, status, account_mode);

alter table public.prop_firm_account_profiles enable row level security;
drop policy if exists "Users read own prop firm account profiles" on public.prop_firm_account_profiles;
create policy "Users read own prop firm account profiles"
  on public.prop_firm_account_profiles for select to authenticated
  using (auth.uid() = user_id);

revoke all on public.prop_firm_account_profiles from anon, authenticated;
grant select on public.prop_firm_account_profiles to authenticated;
grant all on public.prop_firm_account_profiles to service_role;

comment on table public.prop_firm_account_profiles is
  'Account-specific prop-firm rules. User writes and reviewer verification must go through authenticated server handlers using service_role; never trust browser-supplied VERIFIED status.';
comment on column public.prop_firm_account_profiles.policy_rules is
  'Rules transcribed from the cited current program terms and validated server-side before use. No firm-wide defaults are implied.';
comment on column public.prop_firm_account_profiles.broker_account_ref is
  'Non-secret broker account identifier. Never store passwords, API keys, access tokens or investor credentials here.';

commit;
