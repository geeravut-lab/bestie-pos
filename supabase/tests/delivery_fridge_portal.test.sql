-- Round 6 (migration 106): delivery money per bill, platform statements, the fridge log and the holding-company portal feed.
-- The set-up (two platforms, two paid delivery bills) is the same as delivery.test.sql.
\set ON_ERROR_STOP on
\set QUIET on

create or replace function t_exec(uid uuid, role_name text, q text) returns bigint language plpgsql as $$
declare n bigint;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  perform set_config('request.jwt.claim.role', role_name, true);
  execute format('set local role %I', role_name);
  execute q;
  get diagnostics n = row_count;
  execute 'reset role';
  return n;
end $$;
create or replace function t_rows(uid uuid, role_name text, q text, expected bigint, label text) returns void language plpgsql as $$
declare n bigint;
begin
  n := t_exec(uid, role_name, q);
  if n is distinct from expected then raise exception 'FAIL % — expected % rows, got %', label, expected, n; end if;
  raise notice 'PASS %', label;
end $$;
create or replace function t_err(uid uuid, role_name text, q text, state text, label text) returns void language plpgsql as $$
begin
  begin
    perform t_exec(uid, role_name, q);
  exception when others then
    if sqlstate = state then raise notice 'PASS %', label; return; end if;
    raise exception 'FAIL % — expected SQLSTATE %, got % (%)', label, state, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL % — expected an error (%), none raised', label, state;
end $$;

-- text-returning helper: run a query as a user, store its single value
create table t_out (k text primary key, v text);
create or replace function t_val(uid uuid, role_name text, key_ text, q text) returns void language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  perform set_config('request.jwt.claim.role', role_name, true);
  execute format('set local role %I', role_name);
  execute q into r;
  execute 'reset role';
  insert into t_out values (key_, r) on conflict (k) do update set v = excluded.v;
end $$;
grant all on t_out to authenticated, service_role;
grant execute on function t_val(uuid, text, text, text) to authenticated, service_role;









insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'owner@example.test'),
  ('00000000-0000-0000-0000-0000000000d4', 'cashier@example.test'),
  ('00000000-0000-0000-0000-0000000000e5', 'other@example.test');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select * from public.create_org('Cafe Co','Palm Cafe','cafe')$$, 1, 'the owner creates a cafe');
select t_rows('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select * from public.create_org('Other Co','Other','cafe')$$, 1, 'another business exists');
insert into public.staff (org_id, user_id, display_name, role_id)
select o.id, '00000000-0000-0000-0000-0000000000d4', 'Cashier', r.id from public.orgs o join public.roles r on r.org_id = o.id and r.built_in = 'cashier' where o.name = 'Cafe Co';
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'org', $$select id::text from public.orgs where name = 'Cafe Co'$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'store', $$select id::text from public.stores where name = 'Palm Cafe'$$);
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'cashier_staff', $$select id::text from public.staff where display_name = 'Cashier'$$);
update public.legal_entities set tax_id = '0105560123456' where name = 'Cafe Co';
update public.stores set vat_registered = true, vat_bps = 700, branch_code = '00001' where org_id = (select v::uuid from t_out where k='org');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'dev', $$insert into public.devices (org_id, store_id, name, role, revenue_pos_id) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Till', 'cashier', 'POS-1') returning id::text$$);
select t_val(null, 'service_role', 'cat', $$insert into public.menu_categories (org_id, store_id, name) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '{"th":"อาหาร"}') returning id::text$$);
select t_val(null, 'service_role', 'rice', $$insert into public.menu_items (org_id, store_id, category_id, name, prices, station, barcode) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='cat'), '{"th":"ข้าวผัด","en":"Fried rice"}', '{"base": 10000, "delivery": 13000}', 'kitchen', 'RICE-001') returning id::text$$);
select t_val(null, 'service_role', 'tea', $$insert into public.menu_items (org_id, store_id, category_id, name, prices, sku) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='cat'), '{"th":"ชา"}', '{"base": 5000}', 'TEA-1') returning id::text$$);
select t_val(null, 'service_role', 'off', $$insert into public.menu_items (org_id, store_id, category_id, name, prices, barcode, available) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='cat'), '{"th":"หมด"}', '{"base": 100}', 'GONE-01', false) returning id::text$$);

-- ── the module ──
select t_rows(null, 'service_role', $$select 1 where not public.delivery_enabled((select v::uuid from t_out where k='store'))$$, 1, 'delivery is off by default');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_delivery_platform(jsonb_build_object('store_id', (select v from t_out where k='store'), 'code', 'lineman', 'name', 'LINE MAN', 'commission_bps', 3000))$$, '0A000', 'a platform cannot be added while the module is off');
update public.stores set plan = 'pro', module_overrides = module_overrides || '{"delivery": true}'::jsonb where id = (select v::uuid from t_out where k='store');
select t_rows(null, 'service_role', $$select 1 where public.delivery_enabled((select v::uuid from t_out where k='store'))$$, 1, 'on the Pro plan with the switch on it is enabled');

-- ── platforms ──
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.save_delivery_platform(jsonb_build_object('store_id', (select v from t_out where k='store'), 'code', 'lineman', 'name', 'LINE MAN', 'commission_bps', 3000))$$, '42501', 'a cashier cannot set up platforms');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_delivery_platform(jsonb_build_object('store_id', (select v from t_out where k='store'), 'code', 'lineman', 'name', 'LINE MAN', 'commission_bps', 9000))$$, '23514', 'a commission above 50 percent is refused');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_delivery_platform(jsonb_build_object('store_id', (select v from t_out where k='store'), 'code', 'uber', 'name', 'Uber', 'commission_bps', 100))$$, '23514', 'only the known platforms');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'lm', $$select public.save_delivery_platform(jsonb_build_object('store_id', (select v from t_out where k='store'), 'code', 'lineman', 'name', 'LINE MAN', 'commission_bps', 3000))::text$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'grab', $$select public.save_delivery_platform(jsonb_build_object('store_id', (select v from t_out where k='store'), 'code', 'grab', 'name', 'Grab', 'commission_bps', 2500))::text$$);
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_delivery_platform(jsonb_build_object('store_id', (select v from t_out where k='store'), 'code', 'grab', 'name', 'Grab', 'commission_bps', 1))$$, '23505', 'a platform name is used once');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 from public.delivery_platforms$$, 2, 'the cashier can see the platforms (to pick one on a bill)');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select token_hash from public.delivery_platforms$$, '42501', 'but never the token column');
select t_rows('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select 1 from public.delivery_platforms$$, 0, 'another business sees none');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.rotate_delivery_token((select v::uuid from t_out where k='lm'))$$, '42501', 'a cashier cannot make a token');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'tok', $$select public.rotate_delivery_token((select v::uuid from t_out where k='lm'))$$);
select t_rows(null, 'service_role', $$select 1 from public.delivery_platforms where id = (select v::uuid from t_out where k='lm') and token_hash = encode(sha256(convert_to((select v from t_out where k='tok'), 'utf8')), 'hex') and token_hash <> (select v from t_out where k='tok') and token_hint = right((select v from t_out where k='tok'), 4)$$, 1, 'only the hash of the token is kept');

-- ── the intake ──
create or replace function t_items(extra text default '[{"item_id":"x","quantity":1}]') returns jsonb language sql as $$ select extra::jsonb $$;
select t_err(null, 'authenticated', $$select public.delivery_intake('x', '{}'::jsonb)$$, '42501', 'the browser cannot call the intake');
select t_rows(null, 'service_role', $$select 1 where (public.delivery_intake(repeat('a', 64), '{}'::jsonb) ->> 'error') = 'unauthorized'$$, 1, 'a wrong token is refused');
select t_rows(null, 'service_role', $$select 1 where (public.delivery_intake((select v from t_out where k='tok'), '{"items":[{"barcode":"RICE-001","quantity":1}]}'::jsonb) ->> 'error') = 'invalid'$$, 1, 'an order without the platform reference is refused');
select t_rows(null, 'service_role', $$select 1 where (public.delivery_intake((select v from t_out where k='tok'), '{"ref":"LM-1","items":[]}'::jsonb) ->> 'error') = 'invalid'$$, 1, 'an order without items is refused');
select t_rows(null, 'service_role', $$select 1 where (public.delivery_intake((select v from t_out where k='tok'), '{"ref":"LM-1","items":[{"barcode":"NOPE-99","quantity":1}]}'::jsonb) ->> 'error') = 'unknown_item'$$, 1, 'an item Bestie does not know refuses the whole order');
select t_rows(null, 'service_role', $$select 1 where (public.delivery_intake((select v from t_out where k='tok'), '{"ref":"LM-1","items":[{"barcode":"GONE-01","quantity":1}]}'::jsonb) ->> 'error') = 'unknown_item'$$, 1, 'a sold-out item is refused too');
select t_rows(null, 'service_role', $$select 1 where (public.delivery_intake((select v from t_out where k='tok'), '{"ref":"LM-1","items":[{"barcode":"RICE-001","quantity":0}]}'::jsonb) ->> 'error') = 'invalid'$$, 1, 'a quantity of 0 is refused');
select t_rows(null, 'service_role', $$select 1 where not exists (select 1 from public.orders where channel = 'delivery')$$, 1, 'nothing was written by the refusals');
select t_val(null, 'service_role', 'in1', $$select public.delivery_intake((select v from t_out where k='tok'), jsonb_build_object('ref', 'LM-1', 'name', 'Somchai', 'phone', '0811111111', 'address', 'Bungalow 4', 'note', 'no chilli',
  'items', jsonb_build_array(jsonb_build_object('barcode', 'rice-001', 'quantity', 2, 'note', 'spicy'), jsonb_build_object('sku', 'tea-1', 'quantity', 1))))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='in1' and (v::jsonb ->> 'ok') = 'true' and (v::jsonb ->> 'number') = 'DL001' and (v::jsonb ->> 'lines') = '2' and (v::jsonb ->> 'replay') = 'false'$$, 1, 'a good order is taken as DL001 with two lines (barcode and SKU, any letter case)');
select t_val(null, 'service_role', 'o1', $$select v::jsonb ->> 'order_id' from t_out where k='in1'$$);
select t_rows(null, 'service_role', $$select 1 from public.order_lines where order_id = (select v::uuid from t_out where k='o1') and unit_price = 13000 and quantity = 2 and status = 'new' and station = 'kitchen' and note = 'spicy'$$, 1, 'the dish is priced at the DELIVERY price (130, not 100), unsent, for the kitchen');
select t_rows(null, 'service_role', $$select 1 from public.order_lines where order_id = (select v::uuid from t_out where k='o1') and unit_price = 5000 and item_id = (select v::uuid from t_out where k='tea')$$, 1, 'an item with no delivery price uses the base price');
select t_rows(null, 'service_role', $$select 1 from public.orders where id = (select v::uuid from t_out where k='o1') and channel = 'delivery' and status = 'open' and external_ref = 'LM-1' and delivery_platform_id = (select v::uuid from t_out where k='lm') and delivery_info ->> 'name' = 'Somchai' and delivery_info ->> 'address' = 'Bungalow 4'$$, 1, 'the order carries the platform, its reference and the customer');
select t_val(null, 'service_role', 'in1b', $$select public.delivery_intake((select v from t_out where k='tok'), jsonb_build_object('ref', 'LM-1', 'items', jsonb_build_array(jsonb_build_object('barcode', 'RICE-001', 'quantity', 9))))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='in1b' and (v::jsonb ->> 'replay') = 'true' and (v::jsonb ->> 'order_id') = (select v from t_out where k='o1')$$, 1, 'the same platform order again returns the first answer');
select t_rows(null, 'service_role', $$select 1 where (select count(*) from public.orders where channel = 'delivery') = 1$$, 1, 'and no second bill');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 from public.app_notifications where kind = 'delivery.new'$$, 1, 'the managers were told');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$update public.delivery_platforms set token_hash = null where id = (select v::uuid from t_out where k='lm')$$, '42501', 'the browser cannot write a token');
-- a rotated token stops the old one
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'tok2', $$select public.rotate_delivery_token((select v::uuid from t_out where k='lm'))$$);
select t_rows(null, 'service_role', $$select 1 where (public.delivery_intake((select v from t_out where k='tok'), '{"ref":"LM-2","items":[{"barcode":"RICE-001","quantity":1}]}'::jsonb) ->> 'error') = 'unauthorized'$$, 1, 'the old token stops working at once');
-- a platform switched off cannot send
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_delivery_platform(jsonb_build_object('store_id', (select v from t_out where k='store'), 'id', (select v from t_out where k='grab'), 'active', false))$$, 1, 'a platform can be switched off');

-- ── a bill at the till, tied to Grab by hand ──
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$insert into public.orders (id, org_id, store_id, number, business_date, channel) values ('10000000-0000-4000-8000-000000000002', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'A001', (now() at time zone 'Asia/Bangkok')::date, 'delivery')$$, 1, 'the till opens a delivery bill');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$insert into public.order_lines (org_id, store_id, order_id, name, unit_price, quantity, status, sent_at) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '10000000-0000-4000-8000-000000000002', '{"th":"ข้าว"}', 20000, 1, 'sent', now())$$, 1, 'one line of 200.00');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.close_delivery_order(jsonb_build_object('order_id', '10000000-0000-4000-8000-000000000002', 'payment_id', '60000000-0000-4000-8000-000000000001', 'device_id', (select v from t_out where k='dev'), 'subtotal', 20000, 'total', 20000, 'rounding', 0, 'payable', 20000))$$, '55000', 'a bill with no platform cannot be settled by one');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.set_delivery_info(jsonb_build_object('order_id', '10000000-0000-4000-8000-000000000002', 'platform_id', (select v from t_out where k='grab')))$$, '22023', 'a switched-off platform cannot be picked');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_delivery_platform(jsonb_build_object('store_id', (select v from t_out where k='store'), 'id', (select v from t_out where k='grab'), 'active', true))$$, 1, 'Grab is switched on again');
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select public.set_delivery_info(jsonb_build_object('order_id', '10000000-0000-4000-8000-000000000002', 'platform_id', (select v from t_out where k='grab')))$$, '42501', 'another business cannot touch this bill');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.set_delivery_info(jsonb_build_object('order_id', '10000000-0000-4000-8000-000000000002', 'platform_id', (select v from t_out where k='grab'), 'external_ref', 'GF-77', 'name', 'Mia'))$$, 1, 'the cashier ties the bill to Grab order GF-77');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$insert into public.orders (id, org_id, store_id, number, business_date, channel) values ('10000000-0000-4000-8000-000000000003', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'A002', (now() at time zone 'Asia/Bangkok')::date, 'delivery')$$, 1, 'a second delivery bill');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.set_delivery_info(jsonb_build_object('order_id', '10000000-0000-4000-8000-000000000003', 'platform_id', (select v from t_out where k='grab'), 'external_ref', 'GF-77'))$$, '23505', 'a platform order number is used once per platform');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.set_delivery_info(jsonb_build_object('order_id', '10000000-0000-4000-8000-000000000003', 'platform_id', (select v from t_out where k='lm'), 'external_ref', 'GF-77'))$$, 1, 'the same number on another platform is fine');

-- ── closing: the platform pays later ──
create or replace function t_close(p_order text, p_pay text, p_sub bigint, p_total bigint, p_round int default 0) returns jsonb language sql as $$
  select jsonb_build_object('order_id', p_order, 'payment_id', p_pay, 'device_id', (select v from t_out where k='dev'), 'staff_id', (select v from t_out where k='cashier_staff'), 'issued_at', now(), 'lang', 'en',
    'subtotal', p_sub, 'service_charge', 0, 'vat', 0, 'net_before_vat', p_total, 'total', p_total, 'rounding', p_round, 'payable', p_total + p_round, 'vat_bps', 700, 'service_bps', 0, 'price_mode', 'inclusive') $$;
grant execute on function t_close(text, text, bigint, bigint, int) to authenticated, service_role;
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.close_delivery_order(t_close('10000000-0000-4000-8000-000000000002', '60000000-0000-4000-8000-000000000001', 19000, 19000))$$, '23514', 'a bill that is not what the till showed is refused');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.close_delivery_order(t_close('10000000-0000-4000-8000-000000000002', '60000000-0000-4000-8000-000000000001', 20000, 20000, 5))$$, '23514', 'a platform payment is exact (no rounding)');
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select public.close_delivery_order(t_close('10000000-0000-4000-8000-000000000002', '60000000-0000-4000-8000-000000000001', 20000, 20000))$$, '42501', 'another business cannot close it');
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'cl', $$select public.close_delivery_order(t_close('10000000-0000-4000-8000-000000000002', '60000000-0000-4000-8000-000000000001', 20000, 20000))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='cl' and (v::jsonb ->> 'receipt_number') ~ '^[A-Z]\+000001$' and (v::jsonb ->> 'commission') = '5000' and (v::jsonb ->> 'replay') = 'false'$$, 1, 'closed with a server receipt; Grab keeps 25 percent of 200.00 = 50.00');
select t_rows(null, 'service_role', $$select 1 from public.payments where order_id = '10000000-0000-4000-8000-000000000002' and tender = 'platform' and amount = 20000 and status = 'confirmed' and reference = 'platform:grab:GF-77'$$, 1, 'its one payment is the platform tender');
select t_rows(null, 'service_role', $$select 1 from public.orders where id = '10000000-0000-4000-8000-000000000002' and status = 'paid' and commission_amount = 5000$$, 1, 'the bill is paid and the commission is kept on it');
select t_rows(null, 'service_role', $$select 1 where not exists (select 1 from public.points_ledger where order_id = '10000000-0000-4000-8000-000000000002')$$, 1, 'no Points were earned');
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'cl2', $$select public.close_delivery_order(t_close('10000000-0000-4000-8000-000000000002', '60000000-0000-4000-8000-000000000001', 20000, 20000))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='cl2' and (v::jsonb ->> 'replay') = 'true'$$, 1, 'the same request again returns the same receipt');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.close_delivery_order(t_close('10000000-0000-4000-8000-000000000002', '60000000-0000-4000-8000-000000000009', 20000, 20000))$$, '23514', 'a closed bill cannot be closed again');
-- the intake bill (DL001): 2 x 130 + 50 = 310.00, LINE MAN keeps 30 percent = 93.00
update public.order_lines set status = 'sent', sent_at = now() where order_id = (select v::uuid from t_out where k='o1');
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'cl3', $$select public.close_delivery_order(t_close((select v from t_out where k='o1'), '60000000-0000-4000-8000-000000000002', 31000, 31000))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='cl3' and (v::jsonb ->> 'commission') = '9300'$$, 1, 'the LINE MAN bill: commission 30 percent of 310.00 = 93.00');
select t_rows(null, 'service_role', $$select 1 where exists (select 1 from public.audit_log where action = 'payment.tender' and entity_id = '10000000-0000-4000-8000-000000000002' and detail ->> 'platform' = 'grab')$$, 1, 'closing is in the audit trail with the platform');


-- ══ 1 · delivery money ══
create or replace function t_rep() returns jsonb language sql as $$
  select public.delivery_report(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', (current_date - 1)::text, 'to', (current_date + 1)::text)) $$;
grant execute on function t_rep() to authenticated, service_role;
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.set_delivery_money(jsonb_build_object('order_id', '10000000-0000-4000-8000-000000000002', 'promo', 2000))$$, '42501', 'a cashier cannot change the money of a PAID delivery bill');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.set_delivery_money(jsonb_build_object('order_id', '10000000-0000-4000-8000-000000000002', 'promo', -5))$$, '22023', 'a negative promotion is refused');
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select public.set_delivery_money(jsonb_build_object('order_id', '10000000-0000-4000-8000-000000000002', 'promo', 1))$$, '42501', 'another business cannot touch it');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.set_delivery_money(jsonb_build_object('order_id', '10000000-0000-4000-8000-000000000002', 'promo', 2000, 'fees', 500, 'campaign', 'XMAS'))$$, 1, 'the owner records the shop-funded promotion, a fee and the campaign');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 from jsonb_array_elements(t_rep()) e where e ->> 'code' = 'grab' and (e ->> 'promo') = '2000' and (e ->> 'fees') = '500' and (e ->> 'net') = '12500' and (e ->> 'owed') = '12500'$$, 1, 'Grab: 200.00 - 50.00 commission - 20.00 promo - 5.00 fee = 125.00 net and owed');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 from jsonb_array_elements(t_rep()) e where e ->> 'code' = 'lineman' and (e ->> 'net') = '21700' and (e ->> 'promo') = '0'$$, 1, 'a bill with nothing recorded keeps its old net');
select t_rows(null, 'service_role', $$select 1 where public.delivery_bill_net('10000000-0000-4000-8000-000000000002') = 12500$$, 1, 'the net of one bill');
select t_rows(null, 'service_role', $$select 1 from public.audit_log where action = 'settings.change' and entity = 'delivery_bill_money' and entity_id = '10000000-0000-4000-8000-000000000002'$$, 1, 'the change is audited');
-- the campaign report
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'camp', $$select public.delivery_campaign_report(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', (current_date - 1)::text, 'to', (current_date + 1)::text))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out, jsonb_array_elements(v::jsonb) e where k='camp' and e ->> 'campaign' = 'XMAS' and (e ->> 'bills') = '1' and (e ->> 'promo') = '2000' and (e ->> 'gross') = '20000'$$, 1, 'the XMAS campaign: one bill, 200.00 sold, 20.00 promotion paid by the shop');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.delivery_campaign_report(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', current_date::text, 'to', current_date::text))$$, '42501', 'a cashier cannot read campaign results');
-- the handover stamp
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select public.stamp_delivery_handover(jsonb_build_object('order_id', '10000000-0000-4000-8000-000000000002', 'rider', 'x'))$$, '42501', 'another business cannot stamp a handover');
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'ho1', $$select public.stamp_delivery_handover(jsonb_build_object('order_id', '10000000-0000-4000-8000-000000000002', 'rider', 'Bike 12'))::text$$);
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'ho2', $$select public.stamp_delivery_handover(jsonb_build_object('order_id', '10000000-0000-4000-8000-000000000002', 'rider', 'Someone else'))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out a, t_out b where a.k='ho1' and b.k='ho2' and (a.v::jsonb ->> 'replay') = 'false' and (b.v::jsonb ->> 'replay') = 'true' and (b.v::jsonb ->> 'rider') = 'Bike 12' and (a.v::jsonb ->> 'handed_over_at') = (b.v::jsonb ->> 'handed_over_at')$$, 1, 'the bag is handed over once: a second press answers with the first stamp');
select t_rows(null, 'service_role', $$select 1 from public.delivery_bill_money where order_id = '10000000-0000-4000-8000-000000000002' and handed_by = (select v::uuid from t_out where k='cashier_staff') and promo = 2000$$, 1, 'the stamp keeps who handed it over (and the money stays)');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 from jsonb_array_elements(t_rep()) e where e ->> 'code' = 'grab' and (e ->> 'handed') = '1' and (e ->> 'wait_min') is not null$$, 1, 'the report counts the handover and the pickup wait');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$insert into public.orders (id, org_id, store_id, number, business_date, channel) values ('10000000-0000-4000-8000-000000000009', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'A009', (now() at time zone 'Asia/Bangkok')::date, 'takeaway')$$, 1, 'a takeaway bill');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.stamp_delivery_handover(jsonb_build_object('order_id', '10000000-0000-4000-8000-000000000009'))$$, '55000', 'a bill that is not a platform delivery has no handover');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$insert into public.delivery_bill_money (order_id, org_id, store_id, promo) values ('10000000-0000-4000-8000-000000000003', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 1)$$, '42501', 'the browser cannot write bill money directly');

-- ══ statements ══
create or replace function t_stmt(p_platform text, p_ref text, p_lines jsonb) returns text language sql as $$
  select public.import_delivery_statement(jsonb_build_object('platform_id', (select v from t_out where k=p_platform), 'reference', p_ref,
    'period_from', (current_date - 1)::text, 'period_to', (current_date + 1)::text, 'lines', p_lines))::text $$;
grant execute on function t_stmt(text, text, jsonb) to authenticated, service_role;
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select t_stmt('grab', 'W1', '[{"ref":"GF-77","gross":20000,"net":15000}]')$$, '42501', 'a cashier cannot import a platform statement');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select t_stmt('grab', 'W1', '[{"ref":"GF-77","gross":20000,"net":1},{"ref":"GF-77","gross":1,"net":1}]')$$, '22023', 'the same order twice in one statement is refused');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select t_stmt('grab', 'W1', '[{"ref":"GF-77","gross":"lots","net":1}]')$$, '22023', 'a line with a figure that is not a number is refused');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'st', $$select t_stmt('grab', 'GRAB-W49', '[{"ref":"GF-77","gross":20000,"commission":5000,"promo":2500,"fees":500,"net":12000},{"ref":"GF-99","gross":1000,"commission":200,"net":800}]')$$);
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select t_stmt('grab', 'GRAB-W49', '[{"ref":"GF-1","gross":1,"net":1}]')$$, '23505', 'a statement reference is imported once per platform');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'sv', $$select public.delivery_statement_view((select v::uuid from t_out where k='st'))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out, jsonb_array_elements(v::jsonb -> 'lines') e where k='sv' and e ->> 'ref' = 'GF-77' and e ->> 'status' = 'diff' and (e -> 'bill' ->> 'promo') = '2000' and (e -> 'bill' ->> 'net') = '12500'$$, 1, 'GF-77 differs: the platform took 25.00 promotion, the bill says 20.00');
select t_rows(null, 'service_role', $$select 1 from t_out, jsonb_array_elements(v::jsonb -> 'lines') e where k='sv' and e ->> 'ref' = 'GF-99' and e ->> 'status' = 'unknown' and e -> 'order_id' = 'null'::jsonb$$, 1, 'GF-99 is not a bill of this shop');
select t_rows(null, 'service_role', $$select 1 from t_out where k='sv' and jsonb_array_length(v::jsonb -> 'missing') = 0 and (v::jsonb -> 'statement' ->> 'total_net') = '12800'$$, 1, 'no Grab bill is left out; the statement pays 128.00 in all');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.delivery_statement_view((select v::uuid from t_out where k='st'))$$, '42501', 'a cashier cannot read a statement');
-- apply the statement's promotion and fee to the bill → matched
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.apply_statement_line((select id from public.delivery_statement_lines where ref = 'GF-99'))$$, '55000', 'an unknown order cannot be applied');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.apply_statement_line((select id from public.delivery_statement_lines where ref = 'GF-77'))$$, 1, 'the owner accepts the statement for GF-77');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'sv2', $$select public.delivery_statement_view((select v::uuid from t_out where k='st'))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out, jsonb_array_elements(v::jsonb -> 'lines') e where k='sv2' and e ->> 'ref' = 'GF-77' and e ->> 'status' = 'matched'$$, 1, 'now GF-77 matches to the satang');
-- LINE MAN: a statement that leaves the DL001 bill out
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'st2', $$select t_stmt('lm', 'LM-NOV', '[{"ref":"LM-X","gross":500,"net":400}]')$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'sv3', $$select public.delivery_statement_view((select v::uuid from t_out where k='st2'))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out, jsonb_array_elements(v::jsonb -> 'missing') e where k='sv3' and e ->> 'ref' = 'LM-1' and (e ->> 'net') = '21700'$$, 1, 'the LINE MAN bill LM-1 the statement leaves out is listed as missing');
-- record the payout from the statement, once
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.record_statement_payout((select v::uuid from t_out where k='st'))$$, '42501', 'a cashier cannot record a payout from a statement');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'sp1', $$select public.record_statement_payout((select v::uuid from t_out where k='st'))::text$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'sp2', $$select public.record_statement_payout((select v::uuid from t_out where k='st'))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out a, t_out b, public.delivery_payouts p where a.k='sp1' and b.k='sp2' and a.v = b.v and p.id = a.v::uuid and p.amount = 12800 and p.reference = 'statement: GRAB-W49'$$, 1, 'one payout of 128.00 for the statement, however often it is pressed');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 from jsonb_array_elements(t_rep()) e where e ->> 'code' = 'grab' and (e ->> 'paid_out') = '12800' and (e ->> 'owed') = '-800'$$, 1, 'the platform now shows 8.00 overpaid (the unknown GF-99 line)');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.delete_delivery_statement((select v::uuid from t_out where k='st'))$$, '55000', 'a statement with a payout cannot be removed');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.delete_delivery_statement((select v::uuid from t_out where k='st2'))$$, 1, 'a statement without a payout can be removed');
select t_err(null, 'service_role', $$update public.delivery_statement_lines set net = 1$$, '23514', 'statement lines are history');
select t_err(null, 'service_role', $$update public.delivery_statements set reference = 'changed'$$, '23514', 'a statement is history');

-- ══ 2 · fridge log ══
select t_rows(null, 'service_role', $$select 1 where not public.fridge_enabled((select v::uuid from t_out where k='store'))$$, 1, 'the fridge log is off by default');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_fridge(jsonb_build_object('store_id', (select v from t_out where k='store'), 'name', 'Walk-in', 'min_t', 0, 'max_t', 50))$$, '0A000', 'no fridge while the module is off');
update public.stores set module_overrides = module_overrides || '{"fridge.log": true}'::jsonb where id = (select v::uuid from t_out where k='store');
select t_rows(null, 'service_role', $$select 1 where public.fridge_enabled((select v::uuid from t_out where k='store'))$$, 1, 'switched on (the module guard knows fridge.log)');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.save_fridge(jsonb_build_object('store_id', (select v from t_out where k='store'), 'name', 'Walk-in', 'min_t', 0, 'max_t', 50))$$, '42501', 'a cashier cannot set fridges up');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_fridge(jsonb_build_object('store_id', (select v from t_out where k='store'), 'name', 'Walk-in', 'min_t', 50, 'max_t', 0))$$, '23514', 'the lowest must be below the highest');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'fr', $$select public.save_fridge(jsonb_build_object('store_id', (select v from t_out where k='store'), 'name', 'Walk-in', 'kind', 'fridge', 'min_t', 0, 'max_t', 50, 'per_day', 2))::text$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'fz', $$select public.save_fridge(jsonb_build_object('store_id', (select v from t_out where k='store'), 'name', 'Freezer', 'kind', 'freezer', 'min_t', -250, 'max_t', -180, 'per_day', 1))::text$$);
select t_rows(null, 'service_role', $$select 1 from public.audit_log where action = 'settings.change' and entity = 'fridges'$$, 2, 'fridge settings are audited');
-- manual readings
create or replace function t_read(p_fridge text, p_temp int, p_action text default null, p_id text default null) returns text language sql as $$
  select public.record_fridge_reading(jsonb_build_object('fridge_id', (select v from t_out where k=p_fridge), 'temp_t', p_temp, 'action', p_action, 'client_id', p_id))::text $$;
grant execute on function t_read(text, int, text, text) to authenticated, service_role;
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select t_read('fr', 30)$$, '42501', 'another business cannot log this fridge');
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'r1', $$select t_read('fr', 30)$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='r1' and (v::jsonb ->> 'out_of_range') = 'false' and (v::jsonb ->> 'alerted') = 'false'$$, 1, 'the cashier logs 3.0 C: in range, no alert');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select t_read('fr', 80)$$, '23514', 'an out-of-range reading needs the corrective action');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select t_read('fr', 99999, 'x')$$, '22023', 'an impossible temperature is refused');
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'r2', $$select t_read('fr', 80, 'Door was open; closed it and moved the fish to the freezer', '20000000-0000-4000-8000-000000000001')$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='r2' and (v::jsonb ->> 'out_of_range') = 'true' and (v::jsonb ->> 'alerted') = 'true'$$, 1, '8.0 C with its action: out of range and alerted');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 from public.app_notifications where kind = 'fridge.alert'$$, 1, 'the owner (a manager) is told at once');
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'r2b', $$select t_read('fr', 80, 'again', '20000000-0000-4000-8000-000000000001')$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='r2b' and (v::jsonb ->> 'replay') = 'true'$$, 1, 'the same reading sent again (offline replay) is kept once');
select t_err(null, 'service_role', $$update public.fridge_readings set temp_t = 40 where id = '20000000-0000-4000-8000-000000000001'$$, '23514', 'a reading cannot be changed');
select t_err(null, 'service_role', $$delete from public.fridge_readings where id = '20000000-0000-4000-8000-000000000001'$$, '23514', 'nor deleted');
-- acknowledging
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.ack_fridge_alert(jsonb_build_object('reading_id', '20000000-0000-4000-8000-000000000001'))$$, '42501', 'a cashier cannot acknowledge');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 where public.ack_fridge_alert(jsonb_build_object('reading_id', '20000000-0000-4000-8000-000000000001', 'note', 'checked, back to 4 C')) = 1$$, 1, 'the owner acknowledges the alert');
select t_err(null, 'service_role', $$update public.fridge_readings set ack_note = 'rewritten' where id = '20000000-0000-4000-8000-000000000001'$$, '23514', 'an acknowledgement is written once');
-- the sensor
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.rotate_fridge_key((select v::uuid from t_out where k='fz'))$$, '42501', 'a cashier cannot make a sensor key');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'key', $$select public.rotate_fridge_key((select v::uuid from t_out where k='fz'))$$);
select t_rows(null, 'service_role', $$select 1 from public.fridges where id = (select v::uuid from t_out where k='fz') and key_hash = encode(sha256(convert_to((select v from t_out where k='key'), 'utf8')), 'hex') and key_hint = right((select v from t_out where k='key'), 4)$$, 1, 'only the hash of the sensor key is kept');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select key_hash from public.fridges$$, '42501', 'the browser never reads a key hash');
select t_err(null, 'authenticated', $$select public.fridge_sensor_reading('x', 1)$$, '42501', 'the browser cannot post as a sensor');
select t_rows(null, 'service_role', $$select 1 where (public.fridge_sensor_reading(repeat('a', 64), -200) ->> 'error') = 'unauthorized'$$, 1, 'a wrong sensor key is refused');
select t_val(null, 'service_role', 's1', $$select public.fridge_sensor_reading((select v from t_out where k='key'), -120)::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='s1' and (v::jsonb ->> 'out_of_range') = 'true' and (v::jsonb ->> 'alerted') = 'false'$$, 1, 'one warm sensor reading (-12.0 C) is not an alarm yet');
select t_val(null, 'service_role', 's2', $$select public.fridge_sensor_reading((select v from t_out where k='key'), -110)::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='s2' and (v::jsonb ->> 'skipped') = 'true'$$, 1, 'a second post within a minute is answered but not stored');
alter table public.fridge_readings disable trigger fridge_readings_guard_trg;
update public.fridge_readings set created_at = created_at - interval '2 minutes' where source = 'sensor';
alter table public.fridge_readings enable trigger fridge_readings_guard_trg;
select t_val(null, 'service_role', 's3', $$select public.fridge_sensor_reading((select v from t_out where k='key'), -110)::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='s3' and (v::jsonb ->> 'out_of_range') = 'true' and (v::jsonb ->> 'alerted') = 'true'$$, 1, 'the second warm reading in a row alerts');
-- escalation to the owners after 30 minutes without an acknowledgement
select t_rows(null, 'service_role', $$select 1 where public.fridge_escalate() = 0$$, 1, 'nothing to escalate within 30 minutes');
alter table public.fridge_readings disable trigger fridge_readings_guard_trg;
update public.fridge_readings set alerted_at = alerted_at - interval '31 minutes', created_at = created_at - interval '31 minutes' where alerted_at is not null and ack_at is null;
alter table public.fridge_readings enable trigger fridge_readings_guard_trg;
select t_rows(null, 'service_role', $$select 1 where public.fridge_escalate() = 1$$, 1, 'an alert nobody acknowledged in 30 minutes goes to the owners');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 from public.app_notifications where kind = 'fridge.escalate'$$, 1, 'the owner is told');
select t_rows(null, 'service_role', $$select 1 where public.fridge_escalate() = 0$$, 1, 'and only once');
-- missed readings of a past day (two days back, not "yesterday": just after midnight in Bangkok the readings moved back
-- 31 minutes above fall on yesterday and the test failed by the clock)
update public.fridges set created_at = now() - interval '3 days';
select t_rows(null, 'service_role', $$select 1 where public.fridge_missed_check((now() at time zone 'Asia/Bangkok')::date - 2) = 2$$, 1, 'a past day on which both fridges had fewer readings than they should');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 from public.app_notifications where kind = 'fridge.missed'$$, 2, 'the managers are told once per fridge');
-- the log
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'log', $$select public.fridge_log(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', (current_date - 1)::text, 'to', (current_date + 1)::text))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='log' and jsonb_array_length(v::jsonb -> 'fridges') = 2 and jsonb_array_length(v::jsonb -> 'readings') = 4$$, 1, 'the log has both fridges and the four stored readings');
select t_rows(null, 'service_role', $$select 1 from t_out, jsonb_array_elements(v::jsonb -> 'readings') e where k='log' and e ->> 'by' = 'Cashier' and e ->> 'action' like 'Door was open%'$$, 1, 'with who wrote it and the action');
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select public.fridge_log(jsonb_build_object('store_id', (select v from t_out where k='store'), 'from', current_date::text, 'to', current_date::text))$$, '42501', 'another business cannot read it');

-- ══ 3 · portal feed ══
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_portal_feed(jsonb_build_object('org_id', (select v from t_out where k='org'), 'url', 'https://hq.example.test/bestie'))$$, '0A000', 'no portal feed while the integration hub is off');
update public.stores set module_overrides = module_overrides || '{"integration.hub": true}'::jsonb where id = (select v::uuid from t_out where k='store');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.save_portal_feed(jsonb_build_object('org_id', (select v from t_out where k='org'), 'url', 'https://hq.example.test/bestie'))$$, '42501', 'the portal feed is for the owner');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.save_portal_feed(jsonb_build_object('org_id', (select v from t_out where k='org'), 'url', 'http://hq.example.test/bestie'))$$, '22023', 'only an https address');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'feed', $$select public.save_portal_feed(jsonb_build_object('org_id', (select v from t_out where k='org'), 'url', 'https://hq.example.test/bestie', 'days_back', 3))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='feed' and (v::jsonb ->> 'secret') like 'whsec_%'$$, 1, 'the signing secret is shown once, on the first save');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'feed2', $$select public.save_portal_feed(jsonb_build_object('org_id', (select v from t_out where k='org'), 'url', 'https://hq.example.test/bestie', 'days_back', 3))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='feed2' and v::jsonb = '{}'::jsonb$$, 1, 'a later save does not show it again');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select secret from public.portal_feeds$$, '42501', 'the browser never reads the feed secret');
select t_rows(null, 'service_role', $$select 1 from public.audit_log where action = 'settings.change' and entity = 'portal_feeds'$$, 2, 'every save is audited');
-- the hourly tick: three closed days, one version each, queued for the push
select t_rows(null, 'service_role', $$select 1 where public.portal_feed_tick() = 3$$, 1, 'three closed days are queued once');
select t_rows(null, 'service_role', $$select 1 where public.portal_feed_tick() = 0$$, 1, 'nothing changed: nothing is queued again');
update public.stores set name = 'Palm Cafe Haad Rin' where id = (select v::uuid from t_out where k='store');
select t_rows(null, 'service_role', $$select 1 where public.portal_feed_tick() = 3$$, 1, 'a changed figure (here the shop name) makes a new version of every day');
select t_rows(null, 'service_role', $$select 1 from public.portal_versions where version = 2$$, 3, 'version 2 of each day');
select t_val(null, 'service_role', 'claim', $$select public.portal_claim(10)::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='claim' and jsonb_array_length(v::jsonb) = 6 and (v::jsonb -> 0 ->> 'url') = 'https://hq.example.test/bestie' and (v::jsonb -> 0 -> 'payload' ->> 'event') = 'daily.summary'$$, 1, 'the six pushes are handed to the tick with the signed address and the payload');
select t_rows(null, 'service_role', $$select public.portal_report((v::jsonb -> 0 ->> 'id')::uuid, true, 200) from t_out where k='claim'$$, 1, 'a push is reported sent');
select t_rows(null, 'service_role', $$select 1 from public.portal_runs where status = 'sent'$$, 1, 'and is marked sent');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'pget', $$select public.portal_feed_get((select v::uuid from t_out where k='org'))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='pget' and (v::jsonb -> 'feed' ->> 'url') = 'https://hq.example.test/bestie' and jsonb_array_length(v::jsonb -> 'runs') = 6 and not (v::jsonb -> 'feed' ? 'secret')$$, 1, 'the owner reads the settings and the runs (never the secret)');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.portal_feed_get((select v::uuid from t_out where k='org'))$$, '42501', 'a cashier cannot read the feed');
-- today's figures, pulled
select t_val(null, 'service_role', 'pull', $$select public.api_daily((select v::uuid from t_out where k='org'), (now() at time zone 'Asia/Bangkok')::date)::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='pull' and (v::jsonb -> 0 ->> 'version') = '1' and (v::jsonb -> 0 -> 'data' ->> 'bills') = '2' and (v::jsonb -> 0 -> 'data' ->> 'gross') = '51000' and (v::jsonb -> 0 -> 'data' -> 'payments' ->> 'platform') = '51000'$$, 1, 'the pull gives today: two bills, 510.00, all paid by platforms');
select t_err(null, 'service_role', $$select public.api_daily((select v::uuid from t_out where k='org'), (now() at time zone 'Asia/Bangkok')::date + 3)$$, '22023', 'a future date is refused');
-- the file
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'exp', $$select public.portal_export(jsonb_build_object('org_id', (select v from t_out where k='org'), 'from', (current_date - 1)::text, 'to', current_date::text))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='exp' and jsonb_array_length(v::jsonb) = 2$$, 1, 'the file has one row per shop and day');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.portal_export(jsonb_build_object('org_id', (select v from t_out where k='org'), 'from', '2026-01-01', 'to', '2026-12-31'))$$, '22023', 'at most 93 days');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.portal_export(jsonb_build_object('org_id', (select v from t_out where k='org'), 'from', current_date::text, 'to', current_date::text))$$, '42501', 'the file is for the owner');
-- the API scope
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'key2', $$select public.create_api_key(jsonb_build_object('org_id', (select v from t_out where k='org'), 'name', 'HQ portal', 'scopes', jsonb_build_array('daily')))::text$$);
select t_rows(null, 'service_role', $$select 1 from public.api_keys where name = 'HQ portal' and scopes = '{daily}'$$, 1, 'an API key may carry the new scope daily');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.create_api_key(jsonb_build_object('org_id', (select v from t_out where k='org'), 'name', 'Bad', 'scopes', jsonb_build_array('everything')))$$, '23514', 'but no unknown scope');
do $$ begin raise notice 'ALL ROUND 6 TESTS PASSED'; end $$;
