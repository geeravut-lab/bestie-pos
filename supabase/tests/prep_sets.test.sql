-- Prep items, batches, set menus, option dishes, hidden cost (migration 99).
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
-- helpers: an item, a dish with a recipe, a paid bill
create or replace function t_item(th text, unit text, cost bigint, kind text default 'raw', mode text default null, batch bigint default null) returns text language sql as $f$
  insert into public.stock_items (org_id, store_id, name, unit, cost_per_1000, kind, prep_mode, batch_qty)
  values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), jsonb_build_object('th', th), unit, cost, kind, mode, batch) returning id::text $f$;
create or replace function t_dish(th text) returns text language sql as $f$
  insert into public.menu_items (org_id, store_id, category_id, name, prices) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='cat'), jsonb_build_object('th', th), '{"base": 10000}') returning id::text $f$;
create or replace function t_line(dish text, item text, q bigint) returns void language sql as $f$
  insert into public.recipe_lines (org_id, store_id, menu_item_id, item_id, quantity) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), dish::uuid, item::uuid, q) $f$;
create or replace function t_prep(prep text, item text, q bigint) returns void language sql as $f$
  insert into public.prep_lines (org_id, store_id, prep_item_id, item_id, quantity) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), prep::uuid, item::uuid, q) $f$;
create or replace function t_in(item text, q bigint, cost bigint) returns void language sql as $f$
  insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, cost_per_1000) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), item::uuid, 'receive', q, cost) $f$;
create or replace function t_sell(oid text, no text, dish text, q integer, mods jsonb default '[]') returns void language plpgsql as $f$
begin
  insert into public.orders (id, org_id, store_id, number, business_date, channel, status) values (oid::uuid, (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), no, (now() at time zone 'Asia/Bangkok')::date, 'takeaway', 'open');
  insert into public.order_lines (org_id, store_id, order_id, item_id, name, unit_price, quantity, modifiers, status, sent_at) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), oid::uuid, dish::uuid, '{"th":"x"}', 10000, q, mods, 'sent', now());
  update public.orders set status = 'paid' where id = oid::uuid;
end $f$;
create or replace function t_qty(item text) returns bigint language sql as $f$ select quantity from public.stock_items where id = item::uuid $f$;
grant execute on function t_item(text, text, bigint, text, text, bigint), t_dish(text), t_line(text, text, bigint), t_prep(text, text, bigint), t_in(text, bigint, bigint), t_sell(text, text, text, integer, jsonb), t_qty(text) to authenticated, service_role;

select t_val(null, 'service_role', 'fishsauce', $$select t_item('น้ำปลา', 'ml', 4000)$$);
select t_val(null, 'service_role', 'chili', $$select t_item('พริก', 'g', 20000)$$);
select t_val(null, 'service_role', 'lime', $$select t_item('มะนาว', 'pcs', 300000)$$);
select t_val(null, 'service_role', 'npp', $$select t_item('พริกน้ำปลา', 'ml', 0, 'prep', 'simple', 1000)$$);
select t_err(null, 'service_role', $$select t_item('ผิด', 'ml', 0, 'prep', null, 1000)$$, '23514', 'a prep item needs a way of keeping it');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select t_prep((select v from t_out where k='npp'), (select v from t_out where k='fishsauce'), 800)$$, '42501', 'a cashier cannot write a prep recipe');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select t_prep((select v from t_out where k='npp'), (select v from t_out where k='fishsauce'), 800)$$, 1, 'nam pla prik: 800 ml fish sauce per 1 l batch');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select t_prep((select v from t_out where k='npp'), (select v from t_out where k='chili'), 100)$$, 1, '+ 100 g chilli');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select t_prep((select v from t_out where k='npp'), (select v from t_out where k='lime'), 10)$$, 1, '+ 10 limes');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select t_prep((select v from t_out where k='npp'), (select v from t_out where k='npp'), 1)$$, '23514', 'a prep item cannot use itself');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.stock_move(jsonb_build_object('item_id', (select v from t_out where k='npp'), 'kind', 'receive', 'quantity', 100))$$, '22023', 'a prep made to order has no stock to receive');
select t_rows(null, 'service_role', $$select 1 where round(public.stock_unit_cost((select v::uuid from t_out where k='npp'))) = 8200$$, 1, 'its cost: 32.00 sauce + 20.00 chilli + 30.00 limes per 1 l batch = 82.00 per litre');

select t_val(null, 'service_role', 'rice', $$select t_dish('ข้าวผัด')$$);
select t_rows(null, 'service_role', $$select t_line((select v from t_out where k='rice'), (select v from t_out where k='npp'), 30)$$, 1, 'fried rice uses 30 ml nam pla prik');
select t_rows(null, 'service_role', $$select t_in((select v from t_out where k='fishsauce'), 5000, 4000), t_in((select v from t_out where k='chili'), 1000, 20000), t_in((select v from t_out where k='lime'), 100, 300000)$$, 1, 'goods in for the ingredients');
select t_rows(null, 'service_role', $$select t_sell('20000000-0000-4000-8000-000000000001', 'A001', (select v from t_out where k='rice'), 10)$$, 1, '10 fried rice are paid');
select t_rows(null, 'service_role', $$select 1 where t_qty((select v from t_out where k='fishsauce')) = 4760 and t_qty((select v from t_out where k='chili')) = 970 and t_qty((select v from t_out where k='lime')) = 97$$, 1, '300 ml of the prep become 240 ml sauce, 30 g chilli, 3 limes');
select t_rows(null, 'service_role', $$select 1 where t_qty((select v from t_out where k='npp')) = 0 and not exists (select 1 from public.stock_moves where item_id = (select v::uuid from t_out where k='npp'))$$, 1, 'the prep item itself never moves');

-- batch prep: stock made in the kitchen
select t_val(null, 'service_role', 'bones', $$select t_item('โครงไก่', 'g', 3000)$$);
select t_val(null, 'service_role', 'onion', $$select t_item('หอมใหญ่', 'g', 4000)$$);
select t_val(null, 'service_role', 'soup', $$select t_item('น้ำซุป', 'ml', 0, 'prep', 'batch', 5000)$$);
select t_rows(null, 'service_role', $$select t_prep((select v from t_out where k='soup'), (select v from t_out where k='bones'), 2000), t_prep((select v from t_out where k='soup'), (select v from t_out where k='onion'), 500)$$, 1, 'soup: 2 kg bones + 500 g onion per 5 l batch');
select t_rows(null, 'service_role', $$select t_in((select v from t_out where k='bones'), 10000, 3000), t_in((select v from t_out where k='onion'), 5000, 4000)$$, 1, 'goods in');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.produce_prep(jsonb_build_object('item_id', (select v from t_out where k='soup'), 'batches', 2))$$, '42501', 'a cashier cannot make a batch');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.produce_prep(jsonb_build_object('item_id', (select v from t_out where k='npp'), 'batches', 2))$$, '22023', 'a prep made to order is not made in batches');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'run', $$select public.produce_prep(jsonb_build_object('item_id', (select v from t_out where k='soup'), 'batches', 2, 'made', 9000, 'client_id', '40000000-0000-4000-8000-000000000001'))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='run' and (v::jsonb ->> 'cost_total') = '16000' and (v::jsonb ->> 'cost_per_1000') = '1778' and (v::jsonb ->> 'made') = '9000'$$, 1, '2 batches (4 kg bones 120.00 + 1 kg onion 40.00) made 9 l at 17.78 per litre');
select t_rows(null, 'service_role', $$select 1 where t_qty((select v from t_out where k='bones')) = 6000 and t_qty((select v from t_out where k='onion')) = 4000 and t_qty((select v from t_out where k='soup')) = 9000$$, 1, 'the ingredients left the shelf and 9 l of soup came in');
select t_rows(null, 'service_role', $$select 1 from public.stock_lots where item_id = (select v::uuid from t_out where k='soup') and source = 'production' and qty_left = 9000 and cost_per_1000 = 1778$$, 1, 'as one lot at the cost of the ingredients');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.produce_prep(jsonb_build_object('item_id', (select v from t_out where k='soup'), 'batches', 2, 'client_id', '40000000-0000-4000-8000-000000000001'))$$, 1, 'the same request again');
select t_rows(null, 'service_role', $$select 1 from public.production_runs$$, 1, 'makes no second batch');

-- a set and a dish chosen through an option
select t_val(null, 'service_role', 'tea_leaf', $$select t_item('ใบชา', 'g', 50000)$$);
select t_val(null, 'service_role', 'tea', $$select t_dish('ชาไทย')$$);
select t_rows(null, 'service_role', $$select t_line((select v from t_out where k='tea'), (select v from t_out where k='tea_leaf'), 10)$$, 1, 'Thai tea uses 10 g tea leaves');
select t_val(null, 'service_role', 'tomyum', $$select t_dish('ต้มยำ')$$);
select t_rows(null, 'service_role', $$select t_line((select v from t_out where k='tomyum'), (select v from t_out where k='soup'), 300)$$, 1, 'tom yum uses 300 ml soup');
select t_val(null, 'service_role', 'lunch', $$select t_dish('ชุดกลางวัน')$$);
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$insert into public.menu_set_parts (org_id, store_id, set_item_id, part_item_id) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='lunch'), (select v::uuid from t_out where k='rice'))$$, '42501', 'a cashier cannot build a set');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$insert into public.menu_set_parts (org_id, store_id, set_item_id, part_item_id, quantity) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='lunch'), (select v::uuid from t_out where k='rice'), 1), ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='lunch'), (select v::uuid from t_out where k='tea'), 1)$$, 2, 'lunch set = fried rice + Thai tea');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$insert into public.menu_set_parts (org_id, store_id, set_item_id, part_item_id) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='tomyum'), (select v::uuid from t_out where k='lunch'))$$, '23514', 'a set cannot be part of another dish''s set');
select t_val(null, 'service_role', 'grp', $$insert into public.modifier_groups (org_id, store_id, name, min_select, max_select) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '{"th":"เลือกแกง"}', 1, 1) returning id::text$$);
select t_val(null, 'service_role', 'opt_ty', $$insert into public.modifier_options (org_id, store_id, group_id, name) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='grp'), '{"th":"ต้มยำ"}') returning id::text$$);
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$insert into public.modifier_option_dishes (option_id, org_id, store_id, menu_item_id) values ((select v::uuid from t_out where k='opt_ty'), (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='tomyum'))$$, 1, 'the option "tom yum" is the dish tom yum');
select t_rows(null, 'service_role', $$select t_sell('20000000-0000-4000-8000-000000000002', 'A002', (select v from t_out where k='lunch'), 2, jsonb_build_array(jsonb_build_object('id', (select v from t_out where k='opt_ty'), 'name', '{"th":"ต้มยำ"}'::jsonb, 'priceDelta', 0)))$$, 1, '2 lunch sets with tom yum are paid');
select t_rows(null, 'service_role', $$select 1 where t_qty((select v from t_out where k='tea_leaf')) = -20 and t_qty((select v from t_out where k='fishsauce')) = 4712 and t_qty((select v from t_out where k='soup')) = 8400$$, 1, 'the set used its parts (tea 20 g, sauce 48 ml) and the chosen tom yum (600 ml soup)');
select t_rows(null, 'service_role', $$select 1 from public.stock_lot_uses u join public.stock_moves m on m.id = u.move_id join public.stock_lots l on l.id = u.lot_id where m.order_id = '20000000-0000-4000-8000-000000000002' and u.item_id = (select v::uuid from t_out where k='soup') and l.source = 'production' and u.qty = 600$$, 1, 'the soup came from the batch lot');

-- plate cost: a set includes its parts; the shop's hidden % on top
select t_rows(null, 'service_role', $$select 1 where round(public.menu_item_cost((select v::uuid from t_out where k='lunch'))) = 746$$, 1, 'lunch set = 30 ml prep (2.46) + 10 g tea (5.00) = 7.46');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$insert into public.store_cost_settings (store_id, org_id, hidden_bps, energy_per_portion) values ((select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='org'), 500, 300)$$, 1, 'the owner sets 5 % hidden cost and 3.00 energy per portion');
select t_rows(null, 'service_role', $$select 1 where round(public.menu_item_cost((select v::uuid from t_out where k='lunch'))) = 783$$, 1, 'the plate cost carries 5 % on top (7.46 → 7.83)');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$insert into public.menu_item_costs (menu_item_id, org_id, store_id, hidden_bps) values ((select v::uuid from t_out where k='lunch'), (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 0)$$, 1, 'a dish can have its own (0 %)');
select t_rows(null, 'service_role', $$select 1 where round(public.menu_item_cost((select v::uuid from t_out where k='lunch'))) = 746$$, 1, 'and then has none');
update public.stock_items set hidden = true where id = (select v::uuid from t_out where k='chili');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select 1 where (public.hidden_cost_suggestion(jsonb_build_object('store_id', (select v from t_out where k='store'))) ->> 'hidden_bought')::bigint = 20000$$, 1, 'the suggestion counts what was bought of seasoning items (chilli 200.00)');
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.hidden_cost_suggestion(jsonb_build_object('store_id', (select v from t_out where k='store')))$$, '42501', 'a cashier cannot read it');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$update public.stock_items set prep_mode = 'simple' where id = (select v::uuid from t_out where k='soup')$$, '23514', 'a prep item with stock cannot become made to order');

-- ── import from a spreadsheet ──
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.import_stock_items(jsonb_build_object('store_id', (select v from t_out where k='store'), 'rows', '[]'::jsonb))$$, '42501', 'a cashier cannot import stock');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'imp', $$select public.import_stock_items(jsonb_build_object('store_id', (select v from t_out where k='store'), 'rows', jsonb_build_array(
  jsonb_build_object('th', 'ไก่ป๊อบ', 'unit', 'g', 'cost_per_1000', 12000, 'quantity', 1000, 'low_at', 200),
  jsonb_build_object('th', 'น้ำปลา', 'unit', 'ml', 'cost_per_1000', 4000, 'quantity', 0, 'low_at', 0),
  jsonb_build_object('th', 'ผิดหน่วย', 'unit', 'oz', 'cost_per_1000', 1, 'quantity', 0, 'low_at', 0))))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k='imp' and (v::jsonb ->> 'created') = '1' and (v::jsonb ->> 'skipped') = '2'$$, 1, 'one new item; fish sauce already exists and a bad unit is skipped (never overwritten)');
select t_rows(null, 'service_role', $$select 1 from public.stock_items i join public.stock_lots l on l.item_id = i.id where i.name ->> 'th' = 'ไก่ป๊อบ' and i.quantity = 1000 and i.low_at = 200 and l.qty_in = 1000 and l.cost_per_1000 = 12000$$, 1, 'the stock on the sheet becomes an opening lot at its cost');
do $$ begin raise notice 'ALL PREP AND SET TESTS PASSED'; end $$;
