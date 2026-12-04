-- Set menus on the kitchen side and in reports, returns of a set, scale layouts with a verifier digit (migration 109).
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
  ('00000000-0000-0000-0000-0000000000b2', 'manager@example.test'),
  ('00000000-0000-0000-0000-0000000000d4', 'cashier@example.test'),
  ('00000000-0000-0000-0000-0000000000e5', 'other@example.test');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select * from public.create_org('Acme Co','Acme','restaurant')$$, 1, 'owner creates a restaurant');
select t_rows('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select * from public.create_org('Other','Other','cafe')$$, 1, 'another business exists');
insert into public.staff (org_id, user_id, display_name, role_id)
select o.id, u.id, u.n, r.id from public.orgs o
  join (values ('00000000-0000-0000-0000-0000000000b2'::uuid, 'Manager', 'manager'),
               ('00000000-0000-0000-0000-0000000000d4'::uuid, 'Cashier', 'cashier')) as u(id, n, b) on true
  join public.roles r on r.org_id = o.id and r.built_in = u.b
 where o.name = 'Acme Co';
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'org', $$select id::text from public.orgs where name = 'Acme Co'$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'store', $$select id::text from public.stores where name = 'Acme'$$);
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'dev', $$insert into public.devices (org_id, store_id, name, role) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Counter', 'cashier') returning id::text$$);
select t_val(null, 'service_role', 'cashier_staff', $$select id::text from public.staff where display_name = 'Cashier'$$);
select t_val(null, 'service_role', 'cat', $$insert into public.menu_categories (org_id, store_id, name) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '{"th":"จาน"}') returning id::text$$);
create or replace function t_dish(th text, base bigint, station text) returns text language sql as $f$
  insert into public.menu_items (org_id, store_id, category_id, name, prices, station) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='cat'), jsonb_build_object('th', th), jsonb_build_object('base', base), station) returning id::text $f$;
create or replace function t_stock(th text, unit text) returns text language plpgsql as $f$
declare new_id uuid;
begin
  insert into public.stock_items (org_id, store_id, name, unit, cost_per_1000) values ((select t.v::uuid from t_out t where t.k='org'), (select t.v::uuid from t_out t where t.k='store'), jsonb_build_object('th', th), unit, 1000) returning id into new_id;
  insert into public.stock_moves (org_id, store_id, item_id, kind, qty_delta, cost_per_1000) values ((select t.v::uuid from t_out t where t.k='org'), (select t.v::uuid from t_out t where t.k='store'), new_id, 'receive', 10000, 1000);
  return new_id::text;
end $f$;
create or replace function t_recipe(dish text, item text, q bigint) returns void language sql as $f$
  insert into public.recipe_lines (org_id, store_id, menu_item_id, item_id, quantity) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k=dish), (select v::uuid from t_out where k=item), q) $f$;
create or replace function t_qty(k_ text) returns bigint language sql as $f$ select quantity from public.stock_items where id = (select v::uuid from t_out where k=k_) $f$;
grant execute on function t_dish(text, bigint, text), t_stock(text, text), t_recipe(text, text, bigint), t_qty(text) to authenticated, service_role;

-- dishes: fried rice (kitchen, 60.00), iced tea (bar, 40.00), green curry (kitchen, 80.00); the lunch set (150.00) = rice + 2 teas + a curry of choice
select t_val(null, 'service_role', 'rice', $$select t_dish('ข้าวผัด', 6000, 'kitchen')$$);
select t_val(null, 'service_role', 'tea', $$select t_dish('ชาเย็น', 4000, 'bar')$$);
select t_val(null, 'service_role', 'curry', $$select t_dish('แกงเขียวหวาน', 8000, 'kitchen')$$);
select t_val(null, 'service_role', 'lunch', $$select t_dish('ชุดกลางวัน', 15000, 'kitchen')$$);
select t_val(null, 'service_role', 'grain', $$select t_stock('ข้าวสาร', 'g')$$);
select t_val(null, 'service_role', 'leaves', $$select t_stock('ใบชา', 'g')$$);
select t_val(null, 'service_role', 'paste', $$select t_stock('พริกแกง', 'g')$$);
select t_rows(null, 'service_role', $$select t_recipe('rice', 'grain', 100), t_recipe('tea', 'leaves', 10), t_recipe('curry', 'paste', 50)$$, 1, 'rice 100 g grain, tea 10 g leaves, curry 50 g paste');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$insert into public.menu_set_parts (org_id, store_id, set_item_id, part_item_id, quantity) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='lunch'), (select v::uuid from t_out where k='rice'), 1), ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='lunch'), (select v::uuid from t_out where k='tea'), 2)$$, 2, 'the lunch set = fried rice + 2 iced teas');
select t_val(null, 'service_role', 'grp', $$insert into public.modifier_groups (org_id, store_id, name, min_select, max_select) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '{"th":"เลือกแกง"}', 1, 1) returning id::text$$);
select t_val(null, 'service_role', 'opt', $$insert into public.modifier_options (org_id, store_id, group_id, name) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='grp'), '{"th":"แกงเขียวหวาน"}') returning id::text$$);
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$insert into public.modifier_option_dishes (option_id, org_id, store_id, menu_item_id) values ((select v::uuid from t_out where k='opt'), (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), (select v::uuid from t_out where k='curry'))$$, 1, 'the option is the dish green curry');

-- ── 1 · everyone of the shop may read the set structure (the till builds the snapshot from it) ──
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 from public.menu_set_parts$$, 2, 'a cashier reads the set parts');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select 1 from public.modifier_option_dishes$$, 1, 'and the options that stand for a dish');
select t_rows('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select 1 from public.menu_set_parts$$, 0, 'another business reads none');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$delete from public.menu_set_parts$$, 0, 'reading is not writing: a cashier deletes nothing');

-- ── 2 · the snapshot on the line ──
select t_rows(null, 'service_role', $$insert into public.orders (id, org_id, store_id, number, business_date, channel, status, opened_by) values ('90000000-0000-4000-8000-000000000001', (select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'A001', (now() at time zone 'Asia/Bangkok')::date, 'takeaway', 'open', (select v::uuid from t_out where k='cashier_staff'))$$, 1, 'a counter bill');
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'l_set', $$insert into public.order_lines (org_id, store_id, order_id, item_id, name, unit_price, quantity, modifiers, station, status, parts) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '90000000-0000-4000-8000-000000000001', (select v::uuid from t_out where k='lunch'), '{"th":"ชุดกลางวัน"}', 15000, 1, jsonb_build_array(jsonb_build_object('id', (select v from t_out where k='opt'), 'name', '{"th":"แกงเขียวหวาน"}'::jsonb, 'priceDelta', 0)), 'kitchen', 'new', '[{"item_id":"x","name":{"th":"fake"}}]') returning id::text$$);
select t_rows(null, 'service_role', $$select 1 from public.order_lines where id = (select v::uuid from t_out where k='l_set') and jsonb_array_length(parts) = 3
   and parts -> 0 ->> 'item_id' = (select v from t_out where k='rice') and (parts -> 0 ->> 'quantity')::int = 1 and parts -> 0 ->> 'station' = 'kitchen'
   and parts -> 1 ->> 'item_id' = (select v from t_out where k='tea') and (parts -> 1 ->> 'quantity')::int = 2 and parts -> 1 ->> 'station' = 'bar'
   and parts -> 2 ->> 'item_id' = (select v from t_out where k='curry') and (parts -> 2 ->> 'chosen')::boolean$$, 1, 'the database wrote the set''s dishes (rice, 2 teas, the chosen curry) and ignored what the till sent');
select t_val('00000000-0000-0000-0000-0000000000d4', 'authenticated', 'l_rice', $$insert into public.order_lines (org_id, store_id, order_id, item_id, name, unit_price, quantity, station, status) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), '90000000-0000-4000-8000-000000000001', (select v::uuid from t_out where k='rice'), '{"th":"ข้าวผัด"}', 6000, 1, 'kitchen', 'new') returning id::text$$);
select t_rows(null, 'service_role', $$select 1 from public.order_lines where id = (select v::uuid from t_out where k='l_rice') and parts is null$$, 1, 'an ordinary dish has no parts');
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$update public.order_lines set quantity = 2, parts = '[{"item_id":"x","name":{"th":"fake"}}]' where id = (select v::uuid from t_out where k='l_set')$$, 1, 'the till changes the quantity (and tries to change the parts)');
select t_rows(null, 'service_role', $$select 1 from public.order_lines where id = (select v::uuid from t_out where k='l_set') and quantity = 2 and jsonb_array_length(parts) = 3 and parts -> 0 -> 'name' ->> 'th' = 'ข้าวผัด'$$, 1, 'the snapshot never changes by itself');

-- ── 3 · routing (SQL mirror of core stationView) ──
select t_rows(null, 'service_role', $$select 1 from public.order_lines l where l.id = (select v::uuid from t_out where k='l_set')
   and public.line_on_station(l.parts, l.station, 'kitchen') and public.line_on_station(l.parts, l.station, 'bar') and public.line_on_station(l.parts, l.station, null)
   and public.line_parts_for(l.parts, l.station, 'kitchen', l.quantity) = '[{"quantity":2,"name_th":"ข้าวผัด"},{"quantity":2,"name_th":"แกงเขียวหวาน"}]'::jsonb
   and public.line_parts_for(l.parts, l.station, 'bar', l.quantity) = '[{"quantity":4,"name_th":"ชาเย็น"}]'::jsonb$$, 1, 'the kitchen gets rice and curry ×2, the bar 4 teas');
select t_rows(null, 'service_role', $$select 1 where not public.line_on_station('[{"item_id":"a","name":{"th":"ชา"},"quantity":1,"station":"bar"}]', 'kitchen', 'kitchen')
   and public.line_on_station('[{"item_id":"a","name":{"th":"ข้าวเกรียบ"},"quantity":3,"station":null}]', 'kitchen', 'kitchen')
   and public.line_parts_for('[{"item_id":"a","name":{"th":"ข้าวเกรียบ"},"quantity":3,"station":null}]', 'kitchen', 'kitchen', 2) = '[{"quantity":6,"name_th":"ข้าวเกรียบ"}]'::jsonb
   and public.line_parts_for(null, 'bar', 'kitchen', 1) is null and public.line_parts_for(null, 'bar', 'bar', 1) = '[]'::jsonb
   and not public.line_on_station(null, null, null)$$, 1, 'all-bar sets skip the kitchen; no routed part → the set''s own station with every part; plain dishes by their station');

-- ── 4 · print-station jobs ──
update public.stores set printers = '[{"id":"hot","name":"Hot","kind":"network","paper":80,"bridge_url":"http://192.168.1.60:9101/print","stations":["kitchen"]},{"id":"drinks","name":"Drinks","kind":"network","paper":80,"bridge_url":"http://192.168.1.61:9101/print","stations":["bar"]}]'::jsonb where name = 'Acme';
select t_rows(null, 'service_role', $$update public.order_lines set status = 'sent', sent_at = '2026-12-04 12:00:00+07' where order_id = '90000000-0000-4000-8000-000000000001'$$, 2, 'both lines are sent');
select t_rows(null, 'service_role', $$select 1 where public.enqueue_print_jobs('90000000-0000-4000-8000-000000000001', '2026-12-04 12:00:00+07') = 2$$, 1, 'one kitchen job and one bar job');
select t_rows(null, 'service_role', $$select 1 from public.print_jobs where station = 'bar' and jsonb_array_length(lines) = 1 and lines -> 0 ->> 'name_th' = 'ชุดกลางวัน' and lines -> 0 -> 'parts' = '[{"quantity":4,"name_th":"ชาเย็น"}]'::jsonb$$, 1, 'the bar ticket: the set with 4 teas under it');
select t_rows(null, 'service_role', $$select 1 from public.print_jobs where station = 'kitchen' and jsonb_array_length(lines) = 2 and jsonb_array_length(lines -> 0 -> 'parts') = 2 and lines -> 1 -> 'parts' = '[]'::jsonb$$, 1, 'the kitchen ticket: the set with rice + curry, and the plain fried rice');

-- ── 5 · paid: the set's dishes leave the shelf ──
select t_rows('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.close_order_tenders(jsonb_build_object('order_id', '90000000-0000-4000-8000-000000000001', 'device_id', (select v from t_out where k='dev'), 'staff_id', (select v from t_out where k='cashier_staff'), 'issued_at', now(), 'lang', 'th', 'subtotal', 36000, 'service_charge', 0, 'vat', 0, 'net_before_vat', 36000, 'total', 36000, 'rounding', 0, 'payable', 36000, 'vat_bps', 0, 'service_bps', 0, 'price_mode', 'inclusive', 'payments', jsonb_build_array(jsonb_build_object('id', '91000000-0000-4000-8000-000000000001', 'tender', 'cash', 'amount', 36000, 'tendered', 36000, 'change', 0))))$$, 1, 'the 360.00 bill is paid');
select t_rows(null, 'service_role', $$select 1 where t_qty('grain') = 9700 and t_qty('leaves') = 9960 and t_qty('paste') = 9900$$, 1, '3 rice (300 g), 4 teas (40 g), 2 curries (100 g) left the shelf');

-- ── 6 · the report spreads the set over its dishes ──
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.sales_by_item_split(jsonb_build_object('org_id', (select v from t_out where k='org'), 'from', current_date - 1, 'to', current_date + 1))$$, '42501', 'a cashier (no report.view) cannot read it');
select t_err('00000000-0000-0000-0000-0000000000b2', 'authenticated', $$select public.sales_by_item_split(jsonb_build_object('org_id', (select v from t_out where k='org'), 'from', '2025-01-01', 'to', '2026-12-31'))$$, '22023', 'more than 366 days is refused');
select t_err('00000000-0000-0000-0000-0000000000e5', 'authenticated', $$select public.sales_by_item_split(jsonb_build_object('org_id', (select v from t_out where k='org'), 'from', current_date - 1, 'to', current_date + 1))$$, '42501', 'another business cannot');
select t_val('00000000-0000-0000-0000-0000000000b2', 'authenticated', 'rep', $$select public.sales_by_item_split(jsonb_build_object('org_id', (select v from t_out where k='org'), 'store_id', (select v from t_out where k='store'), 'from', current_date - 1, 'to', current_date + 1))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k = 'rep' and (v::jsonb -> 'totals' ->> 'revenue')::bigint = 36000 and (v::jsonb -> 'totals' ->> 'set_lines')::int = 1$$, 1, 'total 360.00, one set line');
select t_rows(null, 'service_role', $$select 1 from t_out, jsonb_array_elements(v::jsonb -> 'items') i where k = 'rep' and i ->> 'name_th' = 'ข้าวผัด' and (i ->> 'quantity')::int = 3 and (i ->> 'revenue')::bigint = 14182 and (i ->> 'direct_revenue')::bigint = 6000 and (i ->> 'set_revenue')::bigint = 8182 and (i ->> 'set_quantity')::int = 2$$, 1, 'rice: 60.00 sold alone + 81.82 of the sets (300.00 × 60/220, with the left-over satang)');
select t_rows(null, 'service_role', $$select 1 from t_out, jsonb_array_elements(v::jsonb -> 'items') i where k = 'rep' and i ->> 'name_th' = 'ชาเย็น' and (i ->> 'quantity')::int = 4 and (i ->> 'revenue')::bigint = 10909$$, 1, 'tea: 4 cups, 109.09');
select t_rows(null, 'service_role', $$select 1 from t_out, jsonb_array_elements(v::jsonb -> 'items') i where k = 'rep' and i ->> 'name_th' = 'แกงเขียวหวาน' and (i ->> 'quantity')::int = 2 and (i ->> 'revenue')::bigint = 10909$$, 1, 'curry: 2, 109.09');
select t_rows(null, 'service_role', $$select 1 from t_out where k = 'rep' and (select sum((i ->> 'revenue')::bigint) from jsonb_array_elements(v::jsonb -> 'items') i) = 36000 and not exists (select 1 from jsonb_array_elements(v::jsonb -> 'items') i where i ->> 'name_th' = 'ชุดกลางวัน')$$, 1, 'the dishes add up to the sales exactly; the set is not an item row');
select t_rows(null, 'service_role', $$select 1 from t_out where k = 'rep' and v::jsonb -> 'sets' = '[{"name_th":"ชุดกลางวัน","name_en":"","quantity":2,"revenue":30000}]'::jsonb$$, 1, 'the set is kept as a reference row');

-- ── 7 · a returned set puts its dishes back ──
select t_val('00000000-0000-0000-0000-0000000000b2', 'authenticated', 'ret', $$select public.create_return(jsonb_build_object('id', '92000000-0000-4000-8000-000000000001', 'order_id', '90000000-0000-4000-8000-000000000001', 'device_id', (select v from t_out where k='dev'), 'staff_id', (select v from t_out where k='cashier_staff'), 'reason', 'changed_mind', 'refund_method', 'cash', 'lines', jsonb_build_array(jsonb_build_object('order_line_id', (select v from t_out where k='l_set'), 'quantity', 1, 'restock', true))))::text$$);
select t_rows(null, 'service_role', $$select 1 from t_out where k = 'ret' and (v::jsonb ->> 'amount')::bigint = 15000$$, 1, 'one set is refunded (150.00)');
select t_rows(null, 'service_role', $$select 1 where t_qty('grain') = 9800 and t_qty('leaves') = 9980 and t_qty('paste') = 9950$$, 1, 'its rice, 2 teas and the chosen curry are back on the shelf');

-- ── 8 · scale layouts with a price / weight verifier digit ──
select t_rows(null, 'service_role', $$select 1 where public.scale_layout_ok('{"prefix":"22","item_digits":4,"value":"price","value_digits":5,"decimals":2,"value_check":true}')
   and public.scale_layout_ok('{"prefix":"20","item_digits":5,"value":"weight","value_digits":5,"decimals":3}')
   and public.scale_layout_ok('{"prefix":"20","item_digits":5,"value":"weight","value_digits":5,"decimals":3,"value_check":false}')
   and not public.scale_layout_ok('{"prefix":"22","item_digits":5,"value":"price","value_digits":5,"decimals":2,"value_check":true}')
   and not public.scale_layout_ok('{"prefix":"2","item_digits":5,"value":"price","value_digits":6,"decimals":2,"value_check":true}')
   and not public.scale_layout_ok('{"prefix":"22","item_digits":4,"value":"price","value_digits":5,"decimals":2,"value_check":"yes"}')$$, 1, 'a verifier digit counts in the 12 digits, only for 4- or 5-digit values, and must be true / false');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$insert into public.suppliers (org_id, store_id, name, scale_layout) values ((select v::uuid from t_out where k='org'), (select v::uuid from t_out where k='store'), 'Fresh market', '{"prefix":"22","item_digits":4,"value":"price","value_digits":5,"decimals":2,"value_check":true}')$$, 1, 'a supplier with that layout can be saved');

select 'ALL sets_receiving_offline TESTS PASSED' as result;
