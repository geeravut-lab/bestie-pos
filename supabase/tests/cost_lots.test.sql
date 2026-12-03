-- Cost lots (migration 98): goods in by pack, FIFO lots and lot uses, shortfall at the latest price, yield, yield test, price-rise alert, rights.
\set ON_ERROR_STOP on
\set QUIET on
alter table public.orgs alter column credit_terms_required set default false;   -- these tests are about the ledger, not the terms (credit_terms.test.sql covers them)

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
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select * from public.create_org('Acme Co','Acme','restaurant')$$, 1, 'owner creates a restaurant');
select t_rows('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select * from public.create_org('Other','Other','cafe')$$, 1, 'a second org exists');
insert into public.staff (org_id, user_id, display_name, role_id)
select o.id, '00000000-0000-0000-0000-0000000000d4', 'Cashier', r.id from public.orgs o join public.roles r on r.org_id = o.id and r.built_in = 'cashier' where o.name = 'Acme Co';
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'org', $$select id::text from public.orgs where name = 'Acme Co'$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'store', $$select id::text from public.stores where name = 'Acme'$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'dev', $$insert into public.devices (org_id, store_id, name, role) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Counter', 'cashier') returning id::text$$);
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'cashier_staff', $$select id::text from public.staff where display_name = 'Cashier'$$);
select t_val(null, 'service_role', 'cat', $$insert into public.menu_categories (org_id, store_id, name) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '{"th":"จาน"}') returning id::text$$);
select t_val(null, 'service_role', 'dish', $$insert into public.menu_items (org_id, store_id, category_id, name, prices) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='cat'), '{"th":"ไก่ทอด"}', '{"base": 10000}') returning id::text$$);

-- chicken in grams, latest price 100.00 / kg
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'chk', $$insert into public.stock_items (org_id, store_id, name, unit, cost_per_1000) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '{"th":"ไก่"}', 'g', 10000) returning id::text$$);

-- ── packs ──
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$insert into public.stock_packs (org_id, store_id, item_id, name, qty) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='chk'), 'ถุง 2 กก.', 2000)$$, '42501', 'a cashier cannot define packs');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'pack', $$insert into public.stock_packs (org_id, store_id, item_id, name, qty, barcode) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='chk'), '  ถุง 2 กก. ', 2000, '8850001112223') returning id::text$$);
select t_rows(null, 'service_role', $$select 1 from public.stock_packs where name = 'ถุง 2 กก.'$$, 1, 'a pack "bag 2 kg" (name trimmed)');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$insert into public.stock_packs (org_id, store_id, item_id, name, qty, barcode) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='chk'), 'อีกถุง', 1000, '8850001112223')$$, '23505', 'a pack barcode is used once per shop');

-- ── goods in by pack: 2 bags for 480.00 → 4,000 g at 120.00 / kg ──
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.receive_stock(jsonb_build_object('item_id', (select v from t_out where k='chk'), 'pack_id', (select v from t_out where k='pack'), 'packs', 2, 'paid', 48000))$$, '42501', 'a cashier cannot record goods in');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'r1', $$select public.receive_stock(jsonb_build_object('item_id', (select v from t_out where k='chk'), 'pack_id', (select v from t_out where k='pack'), 'packs', 2, 'paid', 48000, 'expires_on', '2026-12-31', 'client_id', '30000000-0000-4000-8000-000000000001'))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='r1' and (v::jsonb ->> 'quantity') = '4000' and (v::jsonb ->> 'cost_per_1000') = '12000' and (v::jsonb ->> 'on_hand') = '4000'$$, 1, '2 bags of 2 kg for 480.00 = 4,000 g at 120.00 per kg');
select t_rows(null, 'service_role', $$select 1 from public.stock_lots where item_id = (select v::uuid from t_out where k='chk') and qty_in = 4000 and qty_left = 4000 and cost_per_1000 = 12000 and expires_on = '2026-12-31' and pack_id = (select v::uuid from t_out where k='pack')$$, 1, 'it is one lot with its cost, expiry and pack');
select t_rows(null, 'service_role', $$select 1 from public.stock_items where id = (select v::uuid from t_out where k='chk') and cost_per_1000 = 12000$$, 1, 'the latest price follows');
select t_rows(null, 'service_role', $$select 1 from public.app_notifications where kind = 'stock.price_rise' and user_id = '00000000-0000-0000-0000-0000000000a1'$$, 1, '+20 % against 100.00 (alert level 10 %) tells the owner');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'r1b', $$select public.receive_stock(jsonb_build_object('item_id', (select v from t_out where k='chk'), 'pack_id', (select v from t_out where k='pack'), 'packs', 2, 'paid', 48000, 'client_id', '30000000-0000-4000-8000-000000000001'))::text$$);
select t_rows(null, 'service_role', $$select 1 from public.stock_lots where item_id = (select v::uuid from t_out where k='chk')$$, 1, 'the same request again books nothing new');

-- a second lot by base units: 1,000 g for 150.00
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'r2', $$select public.receive_stock(jsonb_build_object('item_id', (select v from t_out where k='chk'), 'quantity', 1000, 'paid', 15000))::text$$);
select t_rows(null, 'service_role', $$select 1 from public.app_notifications where kind = 'stock.price_rise'$$, 1, 'a second rise on the same day is not told again');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.receive_stock(jsonb_build_object('item_id', (select v from t_out where k='chk'), 'quantity', 0, 'paid', 100))$$, '22023', 'nothing is not goods in');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.receive_stock(jsonb_build_object('item_id', (select v from t_out where k='chk'), 'quantity', 100, 'paid', 1.5))$$, '22023', 'what was paid is whole satang');

-- ── yield: the dish uses 150 g of usable chicken; the chicken yields 75 % ──
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$insert into public.recipe_lines (org_id, store_id, menu_item_id, item_id, quantity) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='dish'), (select v::uuid from t_out where k='chk'), 150)$$, 1, 'fried chicken uses 150 g');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.record_yield_test(jsonb_build_object('item_id', (select v from t_out where k='chk'), 'before', 1000, 'usable', 750))$$, '42501', 'a cashier cannot record a yield test');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.record_yield_test(jsonb_build_object('item_id', (select v from t_out where k='chk'), 'before', 1000, 'usable', 800, 'reuse', 300))$$, '22023', 'usable + reused cannot weigh more than before');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'y1', $$select public.record_yield_test(jsonb_build_object('item_id', (select v from t_out where k='chk'), 'before', 1000, 'usable', 750, 'reuse', 100))::text$$);
select t_rows(null, 'service_role', $$select 1 from public.stock_items where id = (select v::uuid from t_out where k='chk') and yield_bps = 7500 and reuse_bps = 1000$$, 1, 'the yield test sets 75 % usable and 10 % reused');
select t_rows(null, 'service_role', $$select 1 from public.stock_yield_tests where item_id = (select v::uuid from t_out where k='chk') and applied$$, 1, 'and is kept');

-- ── a paid bill of 30 portions: 30 × 150 ÷ 75 % = 6,000 g leave the shelf; 5,000 g in lots, 1,000 g short ──
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$insert into public.orders (id, org_id, store_id, number, business_date, channel) values ('10000000-0000-4000-8000-000000000001', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'A001', (now() at time zone 'Asia/Bangkok')::date, 'takeaway')$$, 1, 'a bill');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$insert into public.order_lines (org_id, store_id, order_id, item_id, name, unit_price, quantity, status, sent_at) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '10000000-0000-4000-8000-000000000001', (select v::uuid from t_out where k='dish'), '{"th":"ไก่ทอด"}', 10000, 30, 'sent', now())$$, 1, '30 × fried chicken');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.close_order_tenders(jsonb_build_object('order_id', '10000000-0000-4000-8000-000000000001', 'device_id', (select v from t_out where k='dev'), 'staff_id', (select v from t_out where k='cashier_staff'), 'issued_at', now(), 'lang', 'en', 'subtotal', 300000, 'service_charge', 0, 'vat', 0, 'net_before_vat', 300000, 'total', 300000, 'rounding', 0, 'payable', 300000, 'vat_bps', 0, 'service_bps', 0, 'price_mode', 'inclusive', 'payments', jsonb_build_array(jsonb_build_object('id', '72000000-0000-4000-8000-000000000001', 'tender', 'cash', 'amount', 300000, 'tendered', 300000, 'change', 0))))$$, 1, 'the bill is paid');
select t_rows(null, 'service_role', $$select 1 from public.stock_moves where kind = 'sale' and qty_delta = -6000$$, 1, '6,000 g leave the shelf (usable ÷ yield)');
select t_rows(null, 'service_role', $$select 1 from public.stock_lot_uses u join public.stock_lots l on l.id = u.lot_id where l.cost_per_1000 = 12000 and u.qty = 4000$$, 1, 'the oldest lot (120.00 / kg) is used first, all 4,000 g');
select t_rows(null, 'service_role', $$select 1 from public.stock_lot_uses u join public.stock_lots l on l.id = u.lot_id where l.cost_per_1000 = 15000 and u.qty = 1000$$, 1, 'then the next lot (150.00 / kg)');
select t_rows(null, 'service_role', $$select 1 from public.stock_lot_uses where lot_id is null and qty = 1000 and cost_per_1000 = 15000$$, 1, 'the missing 1,000 g is costed at the latest price');
select t_rows(null, 'service_role', $$select 1 from public.stock_lot_uses u join public.stock_moves m on m.id = u.move_id where m.kind = 'sale' group by m.id having sum(u.qty * u.cost_per_1000 / 1000) = 78000$$, 1, 'so the sale cost 480.00 + 150.00 + 150.00 = 780.00');
select t_rows(null, 'service_role', $$select 1 from public.stock_items where id = (select v::uuid from t_out where k='chk') and quantity = -1000$$, 1, 'the shelf is 1,000 g short');

-- the next goods in first fills the shortfall
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'r3', $$select public.receive_stock(jsonb_build_object('item_id', (select v from t_out where k='chk'), 'quantity', 3000, 'paid', 42000))::text$$);
select t_rows(null, 'service_role', $$select 1 from public.stock_lots where qty_in = 3000 and qty_left = 2000 and cost_per_1000 = 14000$$, 1, '3,000 g in: 1,000 g covers the shortfall, 2,000 g are left in the lot');
select t_rows(null, 'service_role', $$select 1 from public.stock_items i where i.id = (select v::uuid from t_out where k='chk') and i.quantity = (select sum(qty_left) from public.stock_lots where item_id = i.id)$$, 1, 'the lots left add up to the shelf');

-- a count that finds more makes a lot at the latest price; waste takes from it
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.stock_move(jsonb_build_object('item_id', (select v from t_out where k='chk'), 'kind', 'count', 'quantity', 2500))$$, 1, 'a count of 2,500 g (500 g more)');
select t_rows(null, 'service_role', $$select 1 from public.stock_lots where source = 'count' and qty_in = 500 and cost_per_1000 = 14000$$, 1, 'the surplus is a lot at the latest price');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.stock_move(jsonb_build_object('item_id', (select v from t_out where k='chk'), 'kind', 'waste', 'quantity', 2200, 'reason', 'expired'))$$, 1, 'waste 2,200 g');
select t_rows(null, 'service_role', $$select 1 from public.stock_lots where item_id = (select v::uuid from t_out where k='chk') and qty_left > 0 and source = 'count' and qty_left = 300$$, 1, 'waste takes the older lot first and 200 g of the count lot, leaving 300 g');

-- ── history cannot be changed ──
select t_err(null, 'service_role', $$update public.stock_lots set qty_left = qty_left + 1$$, '23514', 'a lot cannot be topped up by hand');
select t_err(null, 'service_role', $$update public.stock_lots set cost_per_1000 = 1 where qty_left > 0$$, '23514', 'a lot''s cost cannot be changed');
select t_err(null, 'service_role', $$delete from public.stock_lots$$, '23514', 'lots cannot be removed');
select t_err(null, 'service_role', $$update public.stock_lot_uses set qty = 1$$, '23514', 'lot uses cannot be changed');
select t_rows('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select 1 from public.stock_lots$$, 0, 'another business sees no lots');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 from public.stock_lots$$, 0, 'a cashier (no stock rights) sees no lots');

-- ── plate cost uses the lots on hand and the yield ──
select t_rows(null, 'service_role', $$select 1 where public.stock_unit_cost((select v::uuid from t_out where k='chk')) = 14000$$, 1, 'the lots on hand cost 140.00 / kg');
select t_rows(null, 'service_role', $$select 1 where round(public.menu_item_cost((select v::uuid from t_out where k='dish'))) = 2471$$, 1, '150 g ÷ (75 % + 10 % reused) × 140.00 / kg = 24.71');
do $$ begin raise notice 'ALL COST LOT TESTS PASSED'; end $$;
