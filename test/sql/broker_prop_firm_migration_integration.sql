-- Run after the broker schema and prop-firm profile migrations.
do $$
declare legacy record;
begin
  select * into legacy from public.broker_connections
   where user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and account_mode = 'REAL';
  if legacy.provider <> 'DERIV' or legacy.broker_brand <> 'DERIV' or legacy.transport <> 'API' then
    raise exception 'legacy broker row was not backfilled correctly';
  end if;
  if legacy.account_identifier_masked <> '****1234' or legacy.verified_at <> legacy.last_verified_at then
    raise exception 'legacy display or verification metadata was not preserved';
  end if;
  if has_table_privilege('authenticated','public.broker_connections','INSERT') or
     has_table_privilege('authenticated','public.broker_connections','UPDATE') or
     not has_table_privilege('authenticated','public.broker_connections','SELECT') then
    raise exception 'broker connection metadata grants are not read-only for authenticated users';
  end if;
end $$;

-- New adapter codes and multiple accounts per broker/mode must coexist.
insert into public.broker_connections(
 user_id,broker,provider,broker_brand,transport,external_account_id,account_label,
 account_mode,connection_status,verified_at,last_verified_at,account_currency,capabilities
) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','EXAMPLE_MT5','EXAMPLE_MT5','Example Broker','MT5','acct-1','Account 1','DEMO','CONNECTED',now(),now(),'USD','{"accountDiscoveryVerified":true}'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','EXAMPLE_MT5','EXAMPLE_MT5','Example Broker','MT5','acct-2','Account 2','DEMO','CONNECTED',now(),now(),'USD','{"accountDiscoveryVerified":true}');

-- Updating either legacy or canonical identity synchronizes the other.
update public.broker_connections set provider = 'EXAMPLE_API'
 where external_account_id = 'acct-1';
do $$
begin
  if not exists(select 1 from public.broker_connections where external_account_id='acct-1' and broker='EXAMPLE_API' and provider='EXAMPLE_API') then
    raise exception 'provider-to-broker synchronization failed';
  end if;
  if (select count(*) from public.broker_connections where user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' and account_mode='DEMO') <> 2 then
    raise exception 'multiple account identities were not retained';
  end if;
end $$;

-- Emergency control broker constraints accept normalized adapter identifiers.
do $$
begin
  if not exists(select 1 from public.bot_emergency_controls where broker='MT5') then
    raise exception 'legacy emergency control row was lost';
  end if;
end $$;

-- Seed one verified profile for each member through the server role.
insert into public.prop_firm_account_profiles(
 user_id,broker_code,broker_account_ref,account_mode,firm_name,program_name,account_stage,
 policy_rules,rules_source_url,rules_terms_version,status,rules_source_reviewed,reviewed_at,reviewed_by
) values
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','EXAMPLE_MT5','acct-1','DEMO','Example Firm','Two Phase','EVALUATION',
 '{"firmName":"Example Firm","accountMode":"DEMO","maxDailyLossPct":5,"maxOverallLossPct":10,"maxRiskPerTradePct":1,"maxTotalOpenRiskPct":3,"dailyLossBasis":"START_OF_DAY_EQUITY","overallLossBasis":"INITIAL_BALANCE","maxOpenPositions":3,"allowEAs":true,"allowScalping":false,"allowNewsTrading":false,"allowWeekendHolding":true}',
 'https://firm.example/rules','terms-v1','VERIFIED',true,now(), 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','EXAMPLE_MT5','acct-2','DEMO','Example Firm','Two Phase','EVALUATION',
 '{"firmName":"Example Firm","accountMode":"DEMO","maxDailyLossPct":5,"maxOverallLossPct":10,"maxRiskPerTradePct":1,"maxTotalOpenRiskPct":3,"dailyLossBasis":"START_OF_DAY_EQUITY","overallLossBasis":"INITIAL_BALANCE","maxOpenPositions":3,"allowEAs":true,"allowScalping":false,"allowNewsTrading":false,"allowWeekendHolding":true}',
 'https://firm.example/rules','terms-v1','VERIFIED',true,now(), 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');

do $$
begin
  if has_table_privilege('authenticated','public.prop_firm_account_profiles','INSERT') or
     has_table_privilege('authenticated','public.prop_firm_account_profiles','UPDATE') or
     not has_table_privilege('authenticated','public.prop_firm_account_profiles','SELECT') then
    raise exception 'prop-firm profile grants are not read-only for authenticated users';
  end if;
  if not has_table_privilege('service_role','public.prop_firm_account_profiles','INSERT') then
    raise exception 'service role cannot write prop-firm profiles';
  end if;
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',false);
do $$
begin
  if (select count(*) from public.prop_firm_account_profiles) <> 1 then
    raise exception 'RLS did not isolate prop-firm profiles to the authenticated member';
  end if;
end $$;
reset role;
