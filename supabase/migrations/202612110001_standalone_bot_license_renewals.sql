-- Atomic renewal of an existing standalone monthly MT5 license.
-- A renewal extends the original license in place; it never creates a second key.
alter table public.bot_license_orders
  add column if not exists renewal_license_id uuid
  references public.bot_licenses(id);

create unique index if not exists bot_license_orders_one_pending_renewal_uidx
  on public.bot_license_orders(renewal_license_id)
  where renewal_license_id is not null
    and status in ('PENDING_PAYMENT','PAYMENT_PROCESSING','PAYMENT_REVIEW');

create table if not exists public.bot_license_renewal_events (
  order_id uuid primary key references public.bot_license_orders(id) on delete restrict,
  license_id uuid not null references public.bot_licenses(id) on delete restrict,
  previous_expires_at timestamptz,
  renewed_expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

alter table public.bot_license_renewal_events enable row level security;
revoke all on public.bot_license_renewal_events from public, anon, authenticated;
grant all on public.bot_license_renewal_events to service_role;

drop function if exists public.fulfill_standalone_bot_order(uuid,text,numeric,text,text,text);

create function public.fulfill_standalone_bot_order(
  p_order_id uuid,
  p_receipt text,
  p_amount numeric,
  p_phone text,
  p_license_key_hash text,
  p_encrypted_license_key text,
  p_renewal_license_id uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  o public.bot_license_orders%rowtype;
  p public.bot_products%rowtype;
  v_license public.bot_licenses%rowtype;
  v_previous_expiry timestamptz;
  v_renewed_expiry timestamptz;
begin
  select * into o from public.bot_license_orders where id=p_order_id for update;
  if not found then raise exception 'ORDER_NOT_FOUND'; end if;
  if o.status='FULFILLED' then
    return jsonb_build_object('status','ALREADY_FULFILLED','order_id',o.id);
  end if;
  if o.status not in ('PAYMENT_PROCESSING','PENDING_PAYMENT','PAYMENT_REVIEW') then
    raise exception 'ORDER_NOT_PAYABLE';
  end if;
  if round(o.amount_kes,2) <> round(p_amount,2) then raise exception 'AMOUNT_MISMATCH'; end if;
  if o.payment_phone is not null and o.payment_phone <> p_phone then raise exception 'PHONE_MISMATCH'; end if;
  if nullif(trim(p_receipt),'') is null then raise exception 'RECEIPT_REQUIRED'; end if;
  if exists(select 1 from public.bot_license_orders where mpesa_receipt_number=p_receipt and id<>p_order_id) then
    raise exception 'RECEIPT_ALREADY_USED';
  end if;
  if o.renewal_license_id is distinct from p_renewal_license_id then
    raise exception 'RENEWAL_TARGET_MISMATCH';
  end if;
  select * into p from public.bot_products where product_code=o.product_code and active=true;
  if not found then raise exception 'PRODUCT_NOT_ACTIVE'; end if;

  if p_renewal_license_id is not null then
    if p.license_type <> 'MONTHLY' then raise exception 'RENEWAL_PRODUCT_NOT_MONTHLY'; end if;
    select * into v_license from public.bot_licenses
      where id=p_renewal_license_id and product_code=o.product_code
      for update;
    if not found then raise exception 'RENEWAL_LICENSE_NOT_FOUND'; end if;
    if v_license.license_type <> 'MONTHLY' then raise exception 'LICENSE_NOT_RENEWABLE'; end if;
    if v_license.status not in ('ACTIVE','EXPIRED') then raise exception 'LICENSE_NOT_RENEWABLE'; end if;
    if not exists (
      select 1 from public.bot_license_orders original_order
       where original_order.id=v_license.order_id
         and lower(trim(original_order.customer_email))=lower(trim(o.customer_email))
    ) then raise exception 'RENEWAL_CUSTOMER_MISMATCH'; end if;

    v_previous_expiry := v_license.expires_at;
    v_renewed_expiry := greatest(coalesce(v_license.expires_at, now()), now()) + interval '30 days';

    update public.bot_licenses
       set status='ACTIVE', expires_at=v_renewed_expiry
     where id=v_license.id;

    insert into public.bot_license_renewal_events(
      order_id,license_id,previous_expires_at,renewed_expires_at
    ) values (o.id,v_license.id,v_previous_expiry,v_renewed_expiry);

    update public.bot_license_orders
       set status='FULFILLED', payment_reference=p_receipt,
           mpesa_receipt_number=p_receipt, mpesa_paid_phone=p_phone,
           mpesa_paid_amount=p_amount, payment_verified_at=now(),
           paid_at=now(), fulfilled_at=now()
     where id=o.id;

    return jsonb_build_object(
      'status','RENEWED','order_id',o.id,'license_id',v_license.id,
      'previous_expires_at',v_previous_expiry,'expires_at',v_renewed_expiry
    );
  end if;

  if nullif(trim(p_license_key_hash),'') is null
     or nullif(trim(p_encrypted_license_key),'') is null then
    raise exception 'NEW_LICENSE_KEY_REQUIRED';
  end if;

  update public.bot_license_orders set status='PAID', payment_reference=p_receipt,
    mpesa_receipt_number=p_receipt, mpesa_paid_phone=p_phone, mpesa_paid_amount=p_amount,
    payment_verified_at=now(), paid_at=now() where id=p_order_id;

  insert into public.bot_licenses(order_id,product_code,license_key_hash,license_type,expires_at)
  values(p_order_id,o.product_code,p_license_key_hash,p.license_type,
    case when p.license_type='MONTHLY' then now()+interval '30 days' else null end);

  insert into public.bot_license_delivery_outbox(order_id,recipient_email,encrypted_license_key)
  values(p_order_id,o.customer_email,p_encrypted_license_key);

  update public.bot_license_orders set status='FULFILLED',fulfilled_at=now() where id=p_order_id;
  return jsonb_build_object('status','FULFILLED','order_id',o.id);
end;
$$;

revoke all on function public.fulfill_standalone_bot_order(uuid,text,numeric,text,text,text,uuid)
  from public, anon, authenticated;
grant execute on function public.fulfill_standalone_bot_order(uuid,text,numeric,text,text,text,uuid)
  to service_role;
